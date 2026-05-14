import json
import math
import os
import struct
import sys
from datetime import datetime
from pathlib import Path

import bmesh
import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, PointerProperty, StringProperty
from bpy.types import Operator, Panel, PropertyGroup
from mathutils import Vector
from mathutils.geometry import delaunay_2d_cdt, tessellate_polygon


bl_info = {
    "name": "2GIS Capture (Blender)",
    "author": "2GIS",
    "version": (1, 1, 0),
    "blender": (3, 6, 0),
    "location": "View3D > Sidebar > 2GIS",
    "description": "Import decoded MapGL captures from 2GIS Capture desktop: roads, markings, buildings, models, raster tiles.",
    "category": "Import-Export",
}


PROJECT_MAPGL_ROOT = Path(__file__).resolve().parent


def newest_decoded_session(root):
    decoded = root / "decoded"
    if not decoded.is_dir():
        return None
    candidates = [p for p in decoded.iterdir() if p.is_dir() and (p / "summary.json").is_file()]
    if not candidates:
        return None
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return candidates[0]


def default_decoded_dir_string():
    root = mapgl_root()
    picked = newest_decoded_session(root)
    if picked:
        return str(picked)
    return str(root / "decoded")
EARTH_RADIUS = 6378137.0
MARKING_WIDTH_SCALE = 5.0
ROAD_SURFACE_OFFSET_M = 0.035
MARKING_Z = 0.075
MARKING_AREA_Z = 0.08
MARKING_POINT_Z = 0.09
GRADE_LEVEL_HEIGHT_M = 5.0
GRADE_SURFACE_OFFSET_M = 0.03
PEDESTRIAN_GRADE_OFFSET_M = 1.0

_IMPORT_PROGRESS = None
_IMPORT_TILE_CHUNKS = True
_CONSOLE_OPEN_ATTEMPTED = False
_TILE_BOUNDS_BY_KEY = {}
_TERRAIN_SAMPLES = []
_TERRAIN_SAMPLE_GRID = {}
_TERRAIN_GRID_CELL_M = 50.0
_GROUND_ROAD_ITEMS_FOR_Z = []


class ImportProgress:
    def __init__(self, label="2GIS import", total=1, log_path=None):
        self.label = label
        self.total = max(1, int(total or 1))
        self.current = 0
        self.wm = getattr(bpy.context, "window_manager", None)
        self.started = False
        self.log_path = Path(log_path).expanduser() if log_path else None
        self.log_handle = None

    def begin(self):
        if self.log_path:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            self.log_handle = self.log_path.open("a", encoding="utf-8")
            self.log_handle.write("\n")
            self.log_handle.write("=" * 72 + "\n")
            self.log_handle.write(f"{datetime.now().isoformat(timespec='seconds')} {self.label}: begin\n")
            self.log_handle.flush()
        if self.wm and hasattr(self.wm, "progress_begin"):
            self.wm.progress_begin(0, self.total)
            self.started = True
        self.message(f"{self.label}: starting")

    def end(self):
        if self.started and self.wm and hasattr(self.wm, "progress_end"):
            self.wm.progress_end()
        self.message("")
        if self.log_handle:
            self.log_handle.write(f"{datetime.now().isoformat(timespec='seconds')} {self.label}: end\n")
            self.log_handle.flush()
            self.log_handle.close()
            self.log_handle = None

    def message(self, text):
        if text and self.log_handle:
            self.log_handle.write(f"{datetime.now().isoformat(timespec='seconds')} [{self.current}/{self.total}] {text}\n")
            self.log_handle.flush()
        if text:
            try:
                settings = bpy.context.scene.dgis_importer_settings
                settings.last_import_stage = text
                if self.log_path:
                    settings.last_import_log = str(self.log_path)
            except Exception:
                pass
        try:
            if bpy.context.workspace and hasattr(bpy.context.workspace, "status_text_set"):
                bpy.context.workspace.status_text_set(text or None)
        except Exception:
            pass
        if text:
            print(text)

    def set(self, current, text=None):
        self.current = max(0, min(self.total, int(current)))
        if self.started and self.wm and hasattr(self.wm, "progress_update"):
            self.wm.progress_update(self.current)
        if text:
            self.message(text)

    def step(self, text=None):
        self.set(self.current + 1, text)


def progress_message(text):
    if _IMPORT_PROGRESS:
        _IMPORT_PROGRESS.message(text)
    elif text:
        print(text)


def default_import_log_path(decoded_dir):
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return Path(decoded_dir) / f"blender-import-{stamp}.log"


def open_system_console_if_possible():
    global _CONSOLE_OPEN_ATTEMPTED
    if _CONSOLE_OPEN_ATTEMPTED:
        return False
    try:
        bpy.ops.wm.console_toggle()
        _CONSOLE_OPEN_ATTEMPTED = True
        return True
    except Exception as exc:
        print(f"Could not open Blender system console: {exc}")
        _CONSOLE_OPEN_ATTEMPTED = True
        return False


MATERIALS = {
    "road": (0.33, 0.37, 0.42, 1.0),
    "road_overpass": (0.38, 0.42, 0.48, 1.0),
    "road_tunnel": (0.25, 0.28, 0.32, 1.0),
    "road_edge": (0.18, 0.65, 0.90, 1.0),
    "bridge_base": (0.40, 0.48, 0.56, 1.0),
    "underpass_base": (0.34, 0.22, 0.56, 1.0),
    "ped_bridge": (0.95, 0.80, 0.18, 1.0),
    "ped_underpass": (0.48, 0.28, 0.82, 1.0),
    "road_marking_broken": (1.0, 0.48, 0.08, 1.0),
    "road_marking_solid": (1.0, 0.55, 0.10, 1.0),
    "road_marking_double": (1.0, 0.38, 0.04, 1.0),
    "road_marking_crossing": (1.0, 1.0, 1.0, 1.0),
    "road_marking_arrow": (1.0, 1.0, 1.0, 1.0),
    "road_island": (0.78, 0.80, 0.82, 1.0),
    "path_fill": (0.86, 0.84, 0.76, 1.0),
    "tile_stone": (0.86, 0.84, 0.76, 1.0),
    "tile_ground": (0.82, 0.79, 0.69, 1.0),
    "quarter": (0.72, 0.74, 0.74, 1.0),
    "ground": (0.72, 0.74, 0.74, 1.0),
    "terrain": (0.62, 0.66, 0.60, 1.0),
    "green": (0.56, 0.88, 0.28, 1.0),
    "lawn": (0.45, 0.78, 0.20, 1.0),
    "forest": (0.28, 0.58, 0.18, 1.0),
    "tree_model": (0.55, 0.68, 0.36, 1.0),
    "model_object": (0.62, 0.64, 0.64, 1.0),
    "fountain_water": (0.62, 0.86, 0.94, 0.82),
    "water": (0.04, 0.60, 0.88, 0.78),
    "building": (0.86, 0.70, 0.24, 1.0),
    "building_model_hint": (0.68, 0.55, 0.26, 1.0),
    "site_object": (0.55, 0.56, 0.56, 1.0),
    "fence": (0.42, 0.42, 0.40, 1.0),
    "rail": (0.18, 0.18, 0.17, 1.0),
    "route_bus": (0.95, 0.30, 0.14, 1.0),
    "route_tourist": (0.22, 0.56, 0.94, 1.0),
    "indoor": (0.38, 0.52, 0.76, 0.34),
    "poi_marker": (0.05, 0.42, 0.95, 1.0),
    "parking_marker": (0.12, 0.44, 0.90, 1.0),
    "transport_marker": (0.95, 0.54, 0.10, 1.0),
    "floor_marker": (0.62, 0.36, 0.95, 1.0),
    "label_text": (0.05, 0.05, 0.05, 1.0),
}


def decoded_dir_from_args():
    if os.environ.get("BLENDER_2GIS_DECODED_DIR"):
        return Path(os.environ["BLENDER_2GIS_DECODED_DIR"]).expanduser()
    if "--" in sys.argv:
        tail = sys.argv[sys.argv.index("--") + 1 :]
        if tail:
            return Path(tail[0]).expanduser()
    return latest_decoded_dir()


def read_json(path, fallback=None):
    if not path.exists():
        return fallback
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def mapgl_root_candidates():
    roots = []
    if os.environ.get("MAPGL_CAPTURE_ROOT"):
        roots.append(Path(os.environ["MAPGL_CAPTURE_ROOT"]).expanduser())
    roots.extend(
        [
            Path(__file__).resolve().parent,
            Path.cwd(),
            Path.cwd() / "tools" / "mapgl-capture",
            PROJECT_MAPGL_ROOT,
        ]
    )
    seen = set()
    for root in roots:
        key = str(root).lower()
        if key not in seen:
            seen.add(key)
            yield root


def mapgl_root():
    for root in mapgl_root_candidates():
        if (root / "decoded" / "latest.json").exists() or (root / "decode-captures.js").exists():
            return root
    return PROJECT_MAPGL_ROOT


def latest_decoded_dir():
    root = mapgl_root()
    latest_path = root / "decoded" / "latest.json"
    latest = read_json(latest_path, {})
    decoded_dir = latest.get("decodedDir") if isinstance(latest, dict) else None
    if decoded_dir:
        path_val = Path(decoded_dir).expanduser()
        if not path_val.is_absolute():
            path_val = (root / path_val).resolve()
        if path_val.is_dir() and (path_val / "summary.json").is_file():
            return path_val
    picked = newest_decoded_session(root)
    if picked:
        return picked
    return root / "decoded"


def lonlat_to_mercator(lon, lat):
    lat = max(-85.05112878, min(85.05112878, lat))
    x = math.radians(lon) * EARTH_RADIUS
    y = EARTH_RADIUS * math.log(math.tan(math.pi / 4.0 + math.radians(lat) / 2.0))
    return x, y


def find_origin(decoded_dir):
    placements = read_json(decoded_dir / "2gis-model-placements.json", {})
    origin = placements.get("origin") if isinstance(placements, dict) else None
    if origin and "x" in origin and "y" in origin:
        return origin["x"], origin["y"]

    building = read_json(decoded_dir / "rofl-building.geojson", {"features": []})
    coords = []
    for feature in building.get("features", []):
        ring = feature.get("geometry", {}).get("coordinates", [[]])[0]
        coords.extend(ring)
    if not coords:
        return lonlat_to_mercator(61.392198, 55.16923)
    merc = [lonlat_to_mercator(point[0], point[1]) for point in coords]
    return sum(point[0] for point in merc) / len(merc), sum(point[1] for point in merc) / len(merc)


def local_xy(lon, lat, origin):
    x, y = lonlat_to_mercator(lon, lat)
    return x - origin[0], y - origin[1]


def tile_lonlat_bounds(z, x, y):
    n = 2 ** int(z)

    def tile_lon(tx):
        return tx / n * 360.0 - 180.0

    def tile_lat(ty):
        value = math.pi * (1.0 - 2.0 * ty / n)
        return math.degrees(math.atan(math.sinh(value)))

    return tile_lon(x), tile_lat(y + 1), tile_lon(x + 1), tile_lat(y)


class BinaryReader:
    def __init__(self, data):
        self.data = data
        self.offset = 0

    def remaining(self):
        return len(self.data) - self.offset

    def read_u8(self):
        value = self.data[self.offset]
        self.offset += 1
        return value

    def read_u16(self):
        value = struct.unpack_from("<H", self.data, self.offset)[0]
        self.offset += 2
        return value

    def read_u32(self):
        value = struct.unpack_from("<I", self.data, self.offset)[0]
        self.offset += 4
        return value

    def read_i32(self):
        value = struct.unpack_from("<i", self.data, self.offset)[0]
        self.offset += 4
        return value

    def read_svarint(self):
        shift = 0
        value = 0
        while self.remaining() > 0:
            byte = self.read_u8()
            value |= (byte & 0x7F) << shift
            if not (byte & 0x80):
                return (value >> 1) ^ -(value & 1)
            shift += 7
            if shift > 63:
                break
        raise ValueError("Unexpected EOF while reading signed varint")


def material(name):
    mat = bpy.data.materials.get(name)
    color = MATERIALS.get(name, (0.8, 0.8, 0.8, 1.0))
    if mat:
        mat.diffuse_color = color
        if mat.use_nodes:
            bsdf = mat.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                bsdf.inputs["Base Color"].default_value = color
                bsdf.inputs["Alpha"].default_value = color[3]
        return mat
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = color
        bsdf.inputs["Alpha"].default_value = color[3]
        if "Roughness" in bsdf.inputs:
            bsdf.inputs["Roughness"].default_value = 0.72
    mat.blend_method = "BLEND" if color[3] < 1.0 else "OPAQUE"
    mat.use_screen_refraction = False
    return mat


def image_material(name, image_path):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(str(image_path))
    if bsdf:
        mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def unlink_from_all_collections(obj):
    for owner in list(obj.users_collection):
        owner.objects.unlink(obj)


def collection(name):
    col = bpy.data.collections.get(name)
    if col:
        return col
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def data_collection(name):
    col = bpy.data.collections.get(name)
    if col:
        return col
    return bpy.data.collections.new(name)


def child_collection(parent_name, child_name):
    parent = collection(parent_name)
    child = bpy.data.collections.get(child_name)
    if not child:
        child = bpy.data.collections.new(child_name)
    if not any(existing.name == child.name for existing in parent.children):
        try:
            parent.children.link(child)
        except RuntimeError:
            pass
    return child


def tile_child_collection(parent_name, tile_key):
    tiles_root = collection("Tiles")
    tile_name = safe_name(tile_key, "tile_unknown", 80)
    tile_col = bpy.data.collections.get(tile_name)
    if not tile_col:
        tile_col = bpy.data.collections.new(tile_name)
    if not any(existing.name == tile_col.name for existing in tiles_root.children):
        try:
            tiles_root.children.link(tile_col)
        except RuntimeError:
            pass
    child_name = safe_name(f"{tile_name}_{parent_name}", "layer", 100)
    child = bpy.data.collections.get(child_name)
    if not child:
        child = bpy.data.collections.new(child_name)
    if not any(existing.name == child.name for existing in tile_col.children):
        try:
            tile_col.children.link(child)
        except RuntimeError:
            pass
    child["tile_key"] = tile_key
    child["tile_layer"] = parent_name
    tile_col["tile_key"] = tile_key
    return child


def finalize_mesh(mesh, recalc_normals=True, force_up=False, merge_distance=0.0):
    mesh.update()
    for polygon in mesh.polygons:
        polygon.use_smooth = False
    if merge_distance > 0.0:
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_distance)
        bm.to_mesh(mesh)
        bm.free()
        mesh.update()
    if force_up:
        for polygon in mesh.polygons:
            if polygon.normal.z < 0:
                polygon.flip()
        mesh.update()
    if not recalc_normals:
        return
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def finalize_building_mesh(mesh):
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    for polygon in mesh.polygons:
        polygon.use_smooth = False
        if polygon.center.z > 0.1 and polygon.normal.z < 0:
            polygon.flip()
    mesh.update()


def append_point_rings_faces(verts, faces, rings, z=0.0):
    if not rings:
        return 0
    base_offset = len(verts)
    flat_points = []
    for points in rings:
        flat_points.extend(points)
        verts.extend((x, y, z) for x, y in points)
    triangles = tessellate_polygon([[Vector((x, y, 0.0)) for x, y in points] for points in rings])
    faces.extend(tuple(base_offset + index for index in triangle) for triangle in triangles)
    return 1


def ring_to_points(ring, origin):
    points = []
    for lon, lat, *_rest in ring:
        x, y = local_xy(lon, lat, origin)
        points.append((x, y))
    if len(points) > 1 and distance_2d(points[0], points[-1]) < 0.001:
        points.pop()
    return points


def signed_area_2d(points):
    area = 0.0
    for index, point in enumerate(points):
        nxt = points[(index + 1) % len(points)]
        area += point[0] * nxt[1] - nxt[0] * point[1]
    return area * 0.5


def point_in_ring(point, ring):
    x, y = point
    inside = False
    count = len(ring)
    for index in range(count):
        x1, y1 = ring[index]
        x2, y2 = ring[(index + 1) % count]
        intersects = (y1 > y) != (y2 > y)
        if intersects:
            x_at_y = (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-12) + x1
            if x < x_at_y:
                inside = not inside
    return inside


def point_in_polygon_rings(point, rings):
    if not rings or not point_in_ring(point, rings[0]):
        return False
    return not any(point_in_ring(point, hole) for hole in rings[1:])


def polygon_rings_bounds(rings):
    points = [point for ring in rings for point in ring]
    return (
        min(point[0] for point in points),
        min(point[1] for point in points),
        max(point[0] for point in points),
        max(point[1] for point in points),
    )


def expand_bounds(bounds, other):
    if bounds is None:
        return list(other)
    bounds[0] = min(bounds[0], other[0])
    bounds[1] = min(bounds[1], other[1])
    bounds[2] = max(bounds[2], other[2])
    bounds[3] = max(bounds[3], other[3])
    return bounds


def point_in_any_polygon(point, polygon_items):
    x, y = point
    for rings, bounds in polygon_items:
        min_x, min_y, max_x, max_y = bounds
        if x < min_x or x > max_x or y < min_y or y > max_y:
            continue
        if point_in_polygon_rings(point, rings):
            return True
    return False


def distance_to_segment(point, a, b):
    px, py = point
    ax, ay = a
    bx, by = b
    dx = bx - ax
    dy = by - ay
    length_sq = dx * dx + dy * dy
    if length_sq <= 1e-12:
        return distance_2d(point, a)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def point_near_ring(point, ring, tolerance):
    return any(
        distance_to_segment(point, ring[index], ring[(index + 1) % len(ring)]) <= tolerance
        for index in range(len(ring))
    )


def point_in_polygon_rings_with_tolerance(point, rings, tolerance=0.05):
    if point_in_polygon_rings(point, rings):
        return True
    return any(point_near_ring(point, ring, tolerance) for ring in rings)


def rings_are_covered_by_base(rings, base_items, tolerance=0.05):
    if not rings or not base_items:
        return False
    bounds = polygon_rings_bounds(rings)
    for base_rings, base_bounds in base_items:
        if not bounds_overlap(bounds, base_bounds):
            continue
        if all(
            point_in_polygon_rings_with_tolerance(point, base_rings, tolerance)
            for ring in rings
            for point in ring
        ):
            return True
    return False


def geometry_signature(geometry):
    return json.dumps(geometry.get("coordinates", []), separators=(",", ":"), sort_keys=True)


def geometry_local_points(geometry, origin):
    coords = []
    walk_geometry_coords(geometry, coords)
    return [local_xy(coord[0], coord[1], origin) for coord in coords if len(coord) >= 2]


def feature_local_centroid(feature, origin):
    points = geometry_local_points(feature.get("geometry"), origin)
    if not points:
        return None
    return (sum(point[0] for point in points) / len(points), sum(point[1] for point in points) / len(points))


def feature_local_bounds(feature, origin):
    points = geometry_local_points(feature.get("geometry"), origin)
    if not points:
        return None
    return (
        min(point[0] for point in points),
        min(point[1] for point in points),
        max(point[0] for point in points),
        max(point[1] for point in points),
    )


def build_planar_union_mesh(name, polygon_rings, z=0.0, merge_precision=0.001):
    progress_message(f"2GIS import: meshing {name} ({len(polygon_rings)} polygons)")
    vertices_2d = []
    edges = []
    index_by_key = {}

    def vertex_index(point):
        key = (round(point[0] / merge_precision), round(point[1] / merge_precision))
        if key not in index_by_key:
            index_by_key[key] = len(vertices_2d)
            vertices_2d.append(point)
        return index_by_key[key]

    polygon_items = []
    for rings in polygon_rings:
        if not rings:
            continue
        polygon_items.append((rings, polygon_rings_bounds(rings)))
        for ring in rings:
            indices = [vertex_index(point) for point in ring]
            for index, current in enumerate(indices):
                nxt = indices[(index + 1) % len(indices)]
                if current != nxt:
                    edges.append((current, nxt))

    if len(vertices_2d) < 3 or not edges:
        return None, 0

    try:
        cdt_verts, _cdt_edges, cdt_faces, *_rest = delaunay_2d_cdt(
            [Vector((x, y)) for x, y in vertices_2d],
            edges,
            [],
            5,
            1e-5,
        )
    except Exception as exc:
        print(f"CDT union failed for {name}, falling back to per-polygon fill: {exc}")
        verts = []
        faces = []
        count = 0
        for rings, _bounds in polygon_items:
            count += append_point_rings_faces(verts, faces, rings, z=z)
        if not faces:
            return None, 0
        mesh = bpy.data.meshes.new(name + "_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh, recalc_normals=False, force_up=True, merge_distance=merge_precision * 2.0)
        return mesh, count
    verts = [(vertex.x, vertex.y, z) for vertex in cdt_verts]
    faces = []
    for face in cdt_faces:
        if len(face) < 3:
            continue
        center = (
            sum(cdt_verts[index].x for index in face) / len(face),
            sum(cdt_verts[index].y for index in face) / len(face),
        )
        if point_in_any_polygon(center, polygon_items):
            faces.append(tuple(face))

    if not faces:
        return None, 0
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True, merge_distance=merge_precision * 2.0)
    return mesh, len(faces)


def build_simple_polygon_rings_mesh(name, polygon_rings, z=0.0):
    progress_message(f"2GIS import: meshing {name} fast ({len(polygon_rings)} polygons)")
    verts = []
    faces = []
    count = 0
    for rings in polygon_rings:
        count += append_point_rings_faces(verts, faces, rings, z=z)
    if not faces:
        return None, 0
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True)
    return mesh, count


def polygon_to_point_rings(polygon_coords, origin):
    if not polygon_coords:
        return []
    first = polygon_coords[0]
    if first and isinstance(first[0], (int, float)):
        raw_rings = [polygon_coords]
    else:
        raw_rings = polygon_coords

    rings = []
    for index, ring in enumerate(raw_rings):
        points = ring_to_points(ring, origin)
        if len(points) < 3:
            continue
        area = signed_area_2d(points)
        if index == 0 and area < 0:
            points.reverse()
        elif index > 0 and area > 0:
            points.reverse()
        rings.append(points)
    return rings


def distance_2d(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


def safe_name(value, fallback="item", max_len=60):
    text = str(value if value is not None else fallback)
    clean = "".join(char if char.isalnum() or char in "._-" else "_" for char in text)
    return clean[:max_len] or fallback


def append_polygon_faces(verts, faces, polygon_coords, origin, z=0.0, height=0.0):
    rings = polygon_to_point_rings(polygon_coords, origin)
    if not rings:
        return 0
    base_offset = len(verts)
    flat_points = []
    ring_offsets = []
    for points in rings:
        ring_offsets.append(len(flat_points))
        flat_points.extend(points)
        verts.extend((x, y, z) for x, y in points)
    triangles = tessellate_polygon([[Vector((x, y, 0.0)) for x, y in points] for points in rings])
    if height > 0.0:
        top_offset = len(verts)
        verts.extend((x, y, z + height) for x, y in flat_points)
        for triangle in triangles:
            faces.append(tuple(base_offset + index for index in reversed(triangle)))
            faces.append(tuple(top_offset + index for index in triangle))
        for ring_index, points in enumerate(rings):
            ring_base = base_offset + ring_offsets[ring_index]
            top_base = top_offset + ring_offsets[ring_index]
            count = len(points)
            for index in range(count):
                nxt = (index + 1) % count
                if ring_index == 0:
                    faces.append((ring_base + nxt, ring_base + index, top_base + index, top_base + nxt))
                else:
                    faces.append((ring_base + index, ring_base + nxt, top_base + nxt, top_base + index))
    else:
        faces.extend(tuple(base_offset + index for index in triangle) for triangle in triangles)
    return 1


def append_roof_faces(verts, faces, polygon_coords, origin, z):
    rings = polygon_to_point_rings(polygon_coords, origin)
    if not rings:
        return 0
    base_offset = len(verts)
    flat_points = []
    for points in rings:
        flat_points.extend(points)
        verts.extend((x, y, z) for x, y in points)
    triangles = tessellate_polygon([[Vector((x, y, 0.0)) for x, y in points] for points in rings])
    faces.extend(tuple(base_offset + index for index in triangle) for triangle in triangles)
    return len(triangles)


def append_wall_faces(verts, faces, polygon_coords, origin, base_z, top_z):
    rings = polygon_to_point_rings(polygon_coords, origin)
    if not rings or top_z <= base_z:
        return 0
    count_faces = 0
    for ring_index, points in enumerate(rings):
        base_offset = len(verts)
        verts.extend((x, y, base_z) for x, y in points)
        top_offset = len(verts)
        verts.extend((x, y, top_z) for x, y in points)
        count = len(points)
        for index in range(count):
            nxt = (index + 1) % count
            if ring_index == 0:
                faces.append((base_offset + nxt, base_offset + index, top_offset + index, top_offset + nxt))
            else:
                faces.append((base_offset + index, base_offset + nxt, top_offset + nxt, top_offset + index))
            count_faces += 1
    return count_faces


def polygon_mesh(name, ring, origin, height=0.0, z=0.0, mat_name="tile_stone"):
    verts = []
    faces = []
    if not append_polygon_faces(verts, faces, ring, origin, z=z, height=height):
        return None
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(material(mat_name))
    return obj


def add_object(obj, col_name):
    if not obj:
        return
    col = collection(col_name)
    col.objects.link(obj)


def build_tile_bounds(decoded_dir, origin):
    bounds_by_key = {}
    for file_name in (
        "rofl-roadShape.geojson",
        "rofl-building.geojson",
        "rofl-greenRoadbedArea.geojson",
        "rofl-flowerbedArea.geojson",
        "rofl-forestArea.geojson",
        "rofl-roadMarksFinal.geojson",
    ):
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            props = feature.get("properties", {})
            key = props.get("metatile_hash")
            if key is None:
                continue
            bounds = feature_local_bounds(feature, origin)
            if bounds:
                tile_key = safe_name(f"tile_{key}", "tile_unknown", 80)
                bounds_by_key[tile_key] = expand_bounds(bounds_by_key.get(tile_key), bounds)
    return bounds_by_key


def tile_key_for_point(point, fallback="tile_unknown"):
    if not point or not _TILE_BOUNDS_BY_KEY:
        return fallback
    px, py = point
    best_key = None
    best_area = None
    for key, bounds in _TILE_BOUNDS_BY_KEY.items():
        min_x, min_y, max_x, max_y = bounds
        pad = 0.5
        if px < min_x - pad or px > max_x + pad or py < min_y - pad or py > max_y + pad:
            continue
        area = max(0.0, (max_x - min_x) * (max_y - min_y))
        if best_area is None or area < best_area:
            best_key = key
            best_area = area
    return best_key or fallback


def feature_tile_key(feature, origin=None):
    if not _IMPORT_TILE_CHUNKS:
        return "tile_all"
    props = feature.get("properties", {}) if isinstance(feature, dict) else {}
    key = props.get("metatile_hash") or props.get("capture_id") or "unknown"
    fallback = safe_name(f"tile_{key}", "tile_unknown", 80)
    if origin is None:
        return fallback
    return tile_key_for_point(feature_local_centroid(feature, origin), fallback)


def add_tile_object(obj, parent_name, tile_key):
    if not obj:
        return
    tile_child_collection(parent_name, tile_key).objects.link(obj)
    obj["tile_key"] = tile_key
    obj["tile_parent_layer"] = parent_name


def make_no_shadow_object(obj):
    obj.hide_render = False
    if hasattr(obj, "visible_shadow"):
        obj.visible_shadow = False
    if hasattr(obj, "cycles_visibility"):
        obj.cycles_visibility.camera = True
        obj.cycles_visibility.diffuse = True
        obj.cycles_visibility.glossy = True
        obj.cycles_visibility.shadow = False


def delete_collection(name):
    col = bpy.data.collections.get(name)
    if not col:
        return 0
    objects = list(col.objects)
    for child in list(col.children):
        delete_collection(child.name)
    for obj in objects:
        if obj.name in bpy.data.objects:
            bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.collections.remove(col)
    return len(objects)


def clear_import_collections():
    names = [
        "Tiles",
        "Terrain_3D",
        "Raster_reference",
        "Ground_base",
        "Base_quarters",
        "Roads_fill",
        "Road_grade_edges",
        "Bridge_bases",
        "Underpass_bases",
        "Pedestrian_grade_bases",
        "Pedestrian_grade_separation",
        "Road_islands",
        "Tile_plaza",
        "Path_fill",
        "Pedestrian_areas",
        "Pedestrian_crossings",
        "Green_flat",
        "Lawns",
        "Forest",
        "Water",
        "Buildings_extruded",
        "Building_walls",
        "Building_roofs_flat",
        "Building_roofs_triangular",
        "Models_2GIS",
        "Model_sources_2GIS",
        "Point_instances_2GIS",
        "Point_candidates_2GIS",
        "Point_sources_2GIS",
        "Road_markings",
        "Rail",
        "Transit_routes",
        "Indoor_areas",
        "Map_points",
        "Map_labels",
        "Site_objects",
    ]
    names.extend(name for name in bpy.data.collections.keys() if name.startswith("Markings_"))
    names.extend(name for name in bpy.data.collections.keys() if name.startswith("Marking_src_"))
    names.extend(name for name in bpy.data.collections.keys() if name.startswith("Model_src_"))
    names.extend(name for name in bpy.data.collections.keys() if name.startswith("Point_src_"))
    return sum(delete_collection(name) for name in names)


def building_height_m(props):
    raw = props.get("db_height")
    if isinstance(raw, (int, float)) and raw > 0:
        return raw / 100.0
    return None


def fallback_building_height_m(props):
    sublayer = str(props.get("db_sublayer", "")).lower()
    if "roof" in sublayer:
        return None
    return 6.0


def building_base_height_m(props):
    raw = props.get("db_basis_height")
    if isinstance(raw, (int, float)) and raw > 0:
        return raw / 100.0
    return 0.0


def walk_geometry_coords(geometry, out):
    if not geometry:
        return
    geom_type = geometry.get("type")
    if geom_type == "Point":
        out.append(geometry.get("coordinates", []))
    elif geom_type == "LineString":
        out.extend(geometry.get("coordinates", []))
    elif geom_type == "Polygon":
        for ring in geometry.get("coordinates", []):
            out.extend(ring)
    elif geom_type == "MultiPolygon":
        for polygon in geometry.get("coordinates", []):
            for ring in polygon:
                out.extend(ring)


def collect_local_bounds(decoded_dir, origin):
    files = [
        "rofl-roadShape.geojson",
        "rofl-tileArea.geojson",
        "rofl-greenRoadbedArea.geojson",
        "rofl-waterArea.geojson",
        "rofl-building.geojson",
        "2gis-model-instances.geojson",
    ]
    coords = []
    for file_name in files:
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            walk_geometry_coords(feature.get("geometry"), coords)
    points = [local_xy(coord[0], coord[1], origin) for coord in coords if len(coord) >= 2]
    if not points:
        return None
    return {
        "min_x": min(point[0] for point in points),
        "max_x": max(point[0] for point in points),
        "min_y": min(point[1] for point in points),
        "max_y": max(point[1] for point in points),
    }


def collect_cut_polygons(decoded_dir, origin, file_names):
    polygons = []
    for file_name in file_names:
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "Polygon":
                continue
            rings = polygon_to_point_rings(geom.get("coordinates", []), origin)
            if rings:
                polygons.append(rings)
    return polygons


def collect_polygon_items(decoded_dir, origin, file_names, predicate=None):
    items = []
    for file_name in file_names:
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "Polygon":
                continue
            props = feature.get("properties", {})
            if predicate and not predicate(props):
                continue
            rings = polygon_to_point_rings(geom.get("coordinates", []), origin)
            if rings:
                items.append((rings, polygon_rings_bounds(rings), feature, props))
    return items


def point_in_any_polygon_item(point, polygon_items):
    x, y = point
    for rings, bounds, feature, props in polygon_items:
        min_x, min_y, max_x, max_y = bounds
        if x < min_x or x > max_x or y < min_y or y > max_y:
            continue
        if point_in_polygon_rings(point, rings):
            return rings, bounds, feature, props
    return None


def bounds_overlap(a, b):
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def add_cut_holes_to_rings(rings, cut_polygons):
    if not rings or not cut_polygons:
        return rings
    result = [list(ring) for ring in rings]
    target_bounds = polygon_rings_bounds(rings)
    for cut in cut_polygons:
        if not cut:
            continue
        cut_ring = list(cut[0])
        if len(cut_ring) < 3:
            continue
        if not bounds_overlap(target_bounds, polygon_rings_bounds([cut_ring])):
            continue
        if signed_area_2d(cut_ring) > 0:
            cut_ring.reverse()
        result.append(cut_ring)
    return result


def import_ground_base(decoded_dir, origin, margin=30.0, cut_water=True, cut_roads=True):
    bounds = collect_local_bounds(decoded_dir, origin)
    if not bounds:
        return 0
    min_x = bounds["min_x"] - margin
    max_x = bounds["max_x"] + margin
    min_y = bounds["min_y"] - margin
    max_y = bounds["max_y"] + margin
    mask_items = []
    if cut_roads:
        road_items = collect_polygon_items(decoded_dir, origin, ["rofl-roadShape.geojson"], is_road_fill)
        mask_items.extend(item for item in road_items if abs(road_layer_z(item[3])) < 0.1)
    if cut_water:
        mask_items.extend(collect_polygon_items(decoded_dir, origin, ["rofl-waterArea.geojson"]))
    verts = []
    faces = []
    if mask_items:
        progress_message(f"2GIS import: ground grid cut by {len(mask_items)} ground road/water polygons")
        step = 25.0
        x_steps = max(1, int(math.ceil((max_x - min_x) / step)))
        y_steps = max(1, int(math.ceil((max_y - min_y) / step)))
        for ix in range(x_steps):
            x1 = min_x + ix * step
            x2 = min(max_x, x1 + step)
            for iy in range(y_steps):
                y1 = min_y + iy * step
                y2 = min(max_y, y1 + step)
                samples = [
                    ((x1 + x2) * 0.5, (y1 + y2) * 0.5),
                    (x1, y1),
                    (x2, y1),
                    (x2, y2),
                    (x1, y2),
                ]
                if any(point_in_any_polygon_item(sample, mask_items) for sample in samples):
                    continue
                base = len(verts)
                verts.extend([(x1, y1, -0.06), (x2, y1, -0.06), (x2, y2, -0.06), (x1, y2, -0.06)])
                faces.append((base, base + 1, base + 2, base + 3))
    else:
        verts = [(min_x, min_y, -0.06), (max_x, min_y, -0.06), (max_x, max_y, -0.06), (min_x, max_y, -0.06)]
        faces = [(0, 1, 2, 3)]
    if not faces:
        return 0
    mesh = bpy.data.meshes.new("Ground_base_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True)
    obj = bpy.data.objects.new("Ground_base", mesh)
    obj.data.materials.append(material("ground"))
    add_object(obj, "Ground_base")
    return 1


def reset_terrain_samples():
    global _TERRAIN_SAMPLES, _TERRAIN_SAMPLE_GRID
    _TERRAIN_SAMPLES = []
    _TERRAIN_SAMPLE_GRID = {}


def remember_terrain_samples(points):
    global _TERRAIN_SAMPLES, _TERRAIN_SAMPLE_GRID
    if not points:
        return
    start = len(_TERRAIN_SAMPLES)
    _TERRAIN_SAMPLES.extend(points)
    for index, point in enumerate(points, start):
        key = (
            int(math.floor(point[0] / _TERRAIN_GRID_CELL_M)),
            int(math.floor(point[1] / _TERRAIN_GRID_CELL_M)),
        )
        _TERRAIN_SAMPLE_GRID.setdefault(key, []).append(index)


def terrain_height_at_point(point):
    if not _TERRAIN_SAMPLES:
        return 0.0
    cx = int(math.floor(point[0] / _TERRAIN_GRID_CELL_M))
    cy = int(math.floor(point[1] / _TERRAIN_GRID_CELL_M))
    best_index = None
    best_distance = float("inf")
    for radius in range(0, 4):
        for gx in range(cx - radius, cx + radius + 1):
            for gy in range(cy - radius, cy + radius + 1):
                for sample_index in _TERRAIN_SAMPLE_GRID.get((gx, gy), []):
                    sample = _TERRAIN_SAMPLES[sample_index]
                    distance = (sample[0] - point[0]) ** 2 + (sample[1] - point[1]) ** 2
                    if distance < best_distance:
                        best_distance = distance
                        best_index = sample_index
        if best_index is not None:
            return _TERRAIN_SAMPLES[best_index][2]
    return 0.0


def decode_dem_rofl_mesh(data):
    if len(data) < 24 or struct.unpack_from("<I", data, 0)[0] != 777275726:
        return []
    reader = BinaryReader(data)
    reader.read_u32()
    # Tile-local metadata. Bounds are taken from the URL/index, these fields are kept for diagnostics.
    _meta = [reader.read_u16(), reader.read_u16(), reader.read_u16(), reader.read_u16()]
    _min_z = reader.read_i32() / 100.0
    _max_z = reader.read_i32() / 100.0
    group_count = reader.read_u32()
    groups = []
    for _group_index in range(group_count):
        point_count = reader.read_u32()
        positions = [(reader.read_u16(), reader.read_u16()) for _ in range(point_count)]
        heights = []
        cumulative = 0
        for _ in range(point_count):
            cumulative += reader.read_svarint()
            heights.append(cumulative / 100.0)
        index_count = reader.read_u32()
        indices = []
        cumulative = 0
        for _ in range(index_count):
            cumulative += reader.read_svarint()
            indices.append(cumulative)
        if reader.remaining() >= 4:
            normal_count = reader.read_u32()
            skip = min(reader.remaining(), normal_count * 3)
            reader.offset += skip
        if reader.remaining() >= 4:
            attr_count = reader.read_u32()
            for _ in range(attr_count):
                if reader.remaining() < 6:
                    break
                reader.read_u16()
                reader.read_i32()
        groups.append({"positions": positions, "heights": heights, "indices": indices})
    return groups


def dem_position_to_local(px, py, extent, tile_bounds, origin):
    west, south, east, north = tile_bounds
    west_m, south_m = lonlat_to_mercator(west, south)
    east_m, north_m = lonlat_to_mercator(east, north)
    tx = px / extent
    ty = py / extent
    x = west_m + (east_m - west_m) * tx - origin[0]
    y = north_m + (south_m - north_m) * ty - origin[1]
    return x, y


def import_terrain_mesh(decoded_dir, origin):
    reset_terrain_samples()
    index = read_json(decoded_dir / "terrain-dem-index.json", {"tiles": []})
    tiles = index.get("tiles", []) if isinstance(index, dict) else []
    if not tiles:
        progress_message("2GIS import: no decoded DEM terrain tiles")
        return 0
    verts = []
    faces = []
    raw_samples = []
    imported_tiles = 0
    for tile in tiles:
        file_name = tile.get("decodedFile")
        z = tile.get("z")
        x = tile.get("x")
        y = tile.get("y")
        if file_name is None or z is None or x is None or y is None:
            continue
        path = decoded_dir / file_name
        if not path.exists():
            continue
        try:
            groups = decode_dem_rofl_mesh(path.read_bytes())
        except Exception as exc:
            print(f"2GIS import: DEM decode failed for {file_name}: {exc}")
            continue
        if not groups:
            continue
        tile_bounds = tile_lonlat_bounds(int(z), int(x), int(y))
        for group in groups:
            positions = group["positions"]
            heights = group["heights"]
            if not positions or not heights:
                continue
            extent = max(max(max(px, py) for px, py in positions), 1)
            base = len(verts)
            for (px, py), height in zip(positions, heights):
                lx, ly = dem_position_to_local(px, py, extent, tile_bounds, origin)
                raw_samples.append((lx, ly, height))
                verts.append((lx, ly, height))
            indices = group["indices"]
            for offset in range(0, len(indices) - 2, 3):
                a, b, c = indices[offset], indices[offset + 1], indices[offset + 2]
                if a < len(positions) and b < len(positions) and c < len(positions):
                    faces.append((base + a, base + b, base + c))
        imported_tiles += 1
    if not verts or not faces:
        return 0
    base_height = min(point[2] for point in raw_samples)
    verts = [(x, y, z - base_height) for x, y, z in verts]
    remember_terrain_samples(verts)
    mesh = bpy.data.meshes.new("Terrain_3D_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True, merge_distance=0.0)
    obj = bpy.data.objects.new("Terrain_3D", mesh)
    obj.data.materials.append(material("terrain"))
    obj["dem_tile_count"] = int(imported_tiles)
    obj["terrain_base_height_m"] = float(base_height)
    add_object(obj, "Terrain_3D")
    return imported_tiles


def collect_model_building_hints(decoded_dir, origin):
    model_ids = set()
    model_points = []
    data = read_json(decoded_dir / "2gis-model-instances.geojson", {"features": []})
    for feature in data.get("features", []):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Point":
            continue
        props = feature.get("properties", {})
        source = str(props.get("source") or props.get("db_sublayer") or "")
        scale = float(props.get("scale") or 1.0)
        if "model" not in source.lower() and scale < 20.0:
            continue
        for key in ("building_id", "db_id"):
            value = props.get(key)
            if value is not None:
                model_ids.add(str(value))
        coords = geom.get("coordinates", [])
        if len(coords) >= 2:
            model_points.append(local_xy(coords[0], coords[1], origin))
    return model_ids, model_points


def building_has_unique_model(props, rings, model_ids, model_points):
    for key in ("db_id", "building_id"):
        value = props.get(key)
        if value is not None and str(value) in model_ids:
            return True
    bounds = polygon_rings_bounds(rings)
    for point in model_points:
        if point[0] < bounds[0] or point[0] > bounds[2] or point[1] < bounds[1] or point[1] > bounds[3]:
            continue
        if point_in_polygon_rings(point, rings):
            return True
    return False


def import_buildings(decoded_dir, origin, height_scale=1.0):
    count = 0
    base_data = read_json(decoded_dir / "rofl-building.geojson", {"features": []})
    model_ids, model_points = collect_model_building_hints(decoded_dir, origin)
    seen_base_features = set()
    for index, feature in enumerate(base_data.get("features", [])):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Polygon":
            continue
        props = feature.get("properties", {})
        sublayer = str(props.get("db_sublayer", "")).lower()
        if "roof" in sublayer:
            continue
        feature_key = (
            props.get("db_id"),
            props.get("db_height"),
            props.get("db_basis_height"),
            sublayer,
            geometry_signature(geom),
        )
        if feature_key in seen_base_features:
            continue
        seen_base_features.add(feature_key)
        top = building_height_m(props)
        if top is None:
            top = fallback_building_height_m(props)
        if top is None:
            continue
        base_z = building_base_height_m(props) * height_scale
        top_z = max(base_z + 0.2, top * height_scale)
        rings = polygon_to_point_rings(geom["coordinates"], origin)
        if not rings:
            continue
        if building_has_unique_model(props, rings, model_ids, model_points):
            continue
        tile_key = feature_tile_key(feature, origin)
        verts = []
        faces = []
        if not append_wall_faces(verts, faces, geom["coordinates"], origin, base_z, top_z):
            continue
        append_roof_faces(verts, faces, geom["coordinates"], origin, top_z)
        obj_name = f"Building_{safe_name(props.get('db_id') or index, 'building')}_{tile_key}"
        mesh = bpy.data.meshes.new(obj_name + "_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_building_mesh(mesh)
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material("building"))
        obj["db_id"] = str(props.get("db_id") or "")
        obj["db_sublayer"] = str(props.get("db_sublayer") or "")
        obj["height_m"] = float(top_z - base_z)
        add_tile_object(obj, "Buildings_extruded", tile_key)
        count += 1
    return count


def surface_material_name(prefix, props):
    if prefix == "tile":
        material_name = "tile_" + str(props.get("surface_material") or "stone")
        return material_name if material_name in MATERIALS else "tile_stone"
    return prefix


def is_tile_area_import_candidate(props):
    sublayer = str(props.get("db_sublayer", ""))
    if is_road_island(props):
        return True
    if "immersive_park_polygon_pedestrian" in sublayer.lower():
        return True
    if sublayer == "Pedestrian_quarter":
        return True
    return False


def is_road_fill(props):
    return not str(props.get("db_sublayer", "")).lower().startswith("physicalbarrier")


def road_grade_kind(props):
    kind = str(props.get("road_elevation_kind") or "").lower()
    if kind in {"overpass", "tunnel"}:
        return kind
    sublayer = str(props.get("db_sublayer", "")).lower()
    road_part = str(props.get("db_road_part", "")).lower()
    text = f"{sublayer} {road_part}"
    if "underpass" in text or "tunnel" in text:
        return "tunnel"
    if "overpass" in text or "bridge" in text:
        return "overpass"
    return "flat"


def road_tier_index(props):
    value = props.get("road_tier_index")
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def road_layer_z(props):
    tier = road_tier_index(props)
    try:
        z_level = int(props.get("road_z_level") or props.get("traffic_road_z_level") or 0)
    except (TypeError, ValueError):
        z_level = 0
    kind = road_grade_kind(props)
    level = max(abs(tier), abs(z_level), 1)
    if kind == "tunnel":
        return -level * GRADE_LEVEL_HEIGHT_M
    if kind == "overpass":
        return level * GRADE_LEVEL_HEIGHT_M
    if tier or z_level:
        return max(tier, z_level) * GRADE_LEVEL_HEIGHT_M
    return 0.0


def road_surface_z(props):
    base_z = road_layer_z(props)
    return base_z + (ROAD_SURFACE_OFFSET_M if base_z >= 0 else -ROAD_SURFACE_OFFSET_M)


def road_edge_layer_z(_feature, props, _file_name):
    road_part = str(props.get("db_road_part", "")).lower()
    if "descent" in road_part:
        base_z = road_layer_z(props)
        return base_z * 0.5 + (GRADE_SURFACE_OFFSET_M if base_z >= 0 else -GRADE_SURFACE_OFFSET_M)
    base_z = road_layer_z(props)
    return base_z + (GRADE_SURFACE_OFFSET_M if base_z >= 0 else -GRADE_SURFACE_OFFSET_M)


def marking_layer_z(_feature, props, _file_name):
    base_z = road_surface_z(props)
    return base_z + (MARKING_AREA_Z if base_z >= 0 else -MARKING_AREA_Z)


def points_center(points):
    if not points:
        return (0.0, 0.0)
    return (sum(point[0] for point in points) / len(points), sum(point[1] for point in points) / len(points))


def inferred_marking_layer_z(points, props, road_items):
    hit = point_in_any_polygon_item(points_center(points), road_items)
    center = points_center(points)
    if hit:
        base_z = road_surface_z(hit[3])
    else:
        base_z = road_surface_z(props)
    surface_z = road_vertex_z(center, base_z, _GROUND_ROAD_ITEMS_FOR_Z)
    return surface_z + (MARKING_AREA_Z if base_z >= 0 else -MARKING_AREA_Z)


def road_material_name(props):
    kind = road_grade_kind(props)
    if kind == "overpass":
        return "road_overpass"
    if kind == "tunnel":
        return "road_tunnel"
    return "road"


def road_material_name_for_z(z):
    if z >= GRADE_LEVEL_HEIGHT_M * 0.5:
        return "road_overpass"
    if z <= -GRADE_LEVEL_HEIGHT_M * 0.5:
        return "road_tunnel"
    return "road"


def distance_to_polygon_item_edges(point, items, max_distance=80.0):
    best = float("inf")
    px, py = point
    for rings, bounds, _file_name, _props in items:
        if (
            px < bounds[0] - max_distance
            or px > bounds[2] + max_distance
            or py < bounds[1] - max_distance
            or py > bounds[3] + max_distance
        ):
            continue
        for ring in rings:
            if len(ring) < 2:
                continue
            for index in range(len(ring)):
                distance = distance_to_segment(point, ring[index], ring[(index + 1) % len(ring)])
                if distance < best:
                    best = distance
    return best


def smoothstep01(value):
    t = max(0.0, min(1.0, value))
    return t * t * (3.0 - 2.0 * t)


def road_vertex_z(point, target_z, ground_road_items, ramp_length=55.0):
    terrain_z = terrain_height_at_point(point)
    grade_z = target_z
    if abs(target_z) >= GRADE_LEVEL_HEIGHT_M * 0.5 and ground_road_items:
        distance = distance_to_polygon_item_edges(point, ground_road_items, ramp_length)
        if math.isfinite(distance) and distance < ramp_length:
            grade_z = target_z * smoothstep01(distance / ramp_length)
    return terrain_z + grade_z


def append_polygon_faces_with_z_func(verts, faces, polygon_coords, origin, z_func):
    rings = polygon_to_point_rings(polygon_coords, origin)
    if not rings:
        return 0
    base_offset = len(verts)
    flat_points = []
    for points in rings:
        flat_points.extend(points)
        verts.extend((x, y, z_func((x, y))) for x, y in points)
    triangles = tessellate_polygon([[Vector((x, y, 0.0)) for x, y in points] for points in rings])
    faces.extend(tuple(base_offset + index for index in triangle) for triangle in triangles)
    return 1


def build_variable_z_polygon_mesh(name, features, origin, z_func):
    progress_message(f"2GIS import: meshing {name} variable-z ({len(features)} polygons)")
    verts = []
    faces = []
    count = 0
    for feature in features:
        coords = feature.get("geometry", {}).get("coordinates", [])
        count += append_polygon_faces_with_z_func(verts, faces, coords, origin, z_func)
    if not faces:
        return None, 0
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True, merge_distance=0.02)
    return mesh, count


def import_roads(decoded_dir, origin):
    global _GROUND_ROAD_ITEMS_FOR_Z
    data = read_json(decoded_dir / "rofl-roadShape.geojson", {"features": []})
    ground_road_items = [
        item
        for item in collect_polygon_items(decoded_dir, origin, ["rofl-roadShape.geojson"], is_road_fill)
        if abs(road_layer_z(item[3])) < 0.1
    ]
    _GROUND_ROAD_ITEMS_FOR_Z = ground_road_items
    grouped = {}
    count = 0
    for feature in data.get("features", []):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Polygon":
            continue
        props = feature.get("properties", {})
        if not is_road_fill(props):
            continue
        z = round(road_surface_z(props), 3)
        grouped.setdefault((feature_tile_key(feature, origin), z), []).append(feature)

    for (tile_key, z), features in grouped.items():
        polygon_rings = []
        source_categories = set()
        source_sublayers = set()
        for feature in features:
            props = feature.get("properties", {})
            if props.get("category"):
                source_categories.add(str(props.get("category")))
            if props.get("db_sublayer"):
                source_sublayers.add(str(props.get("db_sublayer")))
            rings = polygon_to_point_rings(feature.get("geometry", {}).get("coordinates", []), origin)
            if rings:
                polygon_rings.append(rings)
                count += 1
        suffix = "flat" if abs(z) < 1e-6 else f"z{str(z).replace('-', 'm').replace('.', '_')}"
        mat_name = road_material_name_for_z(z)
        obj_name = f"Roads_fill_{tile_key}_{suffix}"
        if abs(z) >= GRADE_LEVEL_HEIGHT_M * 0.5 or _TERRAIN_SAMPLES:
            mesh, _face_count = build_variable_z_polygon_mesh(
                obj_name,
                features,
                origin,
                lambda point, target_z=z: road_vertex_z(point, target_z, ground_road_items),
            )
        else:
            mesh, _face_count = build_planar_union_mesh(
                obj_name,
                polygon_rings,
                z=z,
                merge_precision=0.02,
            )
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["source_file"] = "rofl-roadShape.geojson"
        obj["feature_count"] = int(len(features))
        obj["road_layer_z"] = float(z)
        obj["source_categories"] = ", ".join(sorted(source_categories))
        obj["source_sublayers"] = ", ".join(sorted(source_sublayers)[:24])
        add_tile_object(obj, "Roads_fill", tile_key)

    outline_file = decoded_dir / "rofl-roadOutline.geojson"
    if outline_file.exists():
        count += import_line_strips_by_z(
            decoded_dir,
            origin,
            [("rofl-roadOutline.geojson", "road_edge", None, 0.18)],
            "Road_grade_edges",
            road_edge_layer_z,
            default_width=0.18,
        )
    return count


def import_polygon_layer(
    decoded_dir,
    origin,
    file_name,
    collection_name,
    mat_prefix,
    z=0.0,
    predicate=None,
    merge_distance=0.0,
    cut_file_names=None,
):
    data = read_json(decoded_dir / file_name, {"features": []})
    cut_polygons = collect_cut_polygons(decoded_dir, origin, cut_file_names or []) if cut_file_names else []
    grouped = {}
    for feature in data.get("features", []):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Polygon":
            continue
        props = feature.get("properties", {})
        if predicate and not predicate(props):
            continue
        mat_name = surface_material_name(mat_prefix, props)
        if mat_name not in MATERIALS:
            mat_name = mat_prefix
        grouped.setdefault((feature_tile_key(feature, origin), mat_name), []).append(feature)

    count = 0
    for (tile_key, mat_name), features in grouped.items():
        polygon_rings = []
        for feature in features:
            geom = feature.get("geometry", {})
            rings = polygon_to_point_rings(geom.get("coordinates", []), origin)
            if rings:
                rings = add_cut_holes_to_rings(rings, cut_polygons)
                polygon_rings.append(rings)
                count += 1
        obj_name = f"{collection_name}_{tile_key}_{safe_name(mat_name)}"
        mesh, _face_count = build_planar_union_mesh(
            obj_name,
            polygon_rings,
            z=z,
            merge_precision=max(0.001, merge_distance or 0.001),
        )
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["source_file"] = file_name
        obj["feature_count"] = int(len(features))
        add_tile_object(obj, collection_name, tile_key)
    return count


def import_polygon_layer_single(
    decoded_dir,
    origin,
    file_name,
    collection_name,
    mat_name,
    z=0.0,
    predicate=None,
    merge_distance=0.0,
):
    data = read_json(decoded_dir / file_name, {"features": []})
    polygon_rings = []
    count = 0
    for feature in data.get("features", []):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Polygon":
            continue
        props = feature.get("properties", {})
        if predicate and not predicate(props):
            continue
        rings = polygon_to_point_rings(geom.get("coordinates", []), origin)
        if rings:
            polygon_rings.append(rings)
            count += 1
    obj_name = collection_name
    mesh, _face_count = build_planar_union_mesh(
        obj_name,
        polygon_rings,
        z=z,
        merge_precision=max(0.001, merge_distance or 0.001),
    )
    if not mesh:
        return 0
    obj = bpy.data.objects.new(obj_name, mesh)
    obj.data.materials.append(material(mat_name))
    obj["source_file"] = file_name
    obj["feature_count"] = int(count)
    add_object(obj, collection_name)
    return count


def import_multi_polygon_layers(
    decoded_dir,
    origin,
    specs,
    collection_name,
    mat_prefix,
    z=0.0,
    merge_distance=0.0,
    cut_file_names=None,
    simple_mesh=False,
):
    grouped = {}
    source_files = []
    cut_polygons = collect_cut_polygons(decoded_dir, origin, cut_file_names or []) if cut_file_names else []
    for spec in specs:
        file_name = spec[0]
        prefix = spec[1] if len(spec) > 1 else mat_prefix
        predicate = spec[2] if len(spec) > 2 else None
        source_files.append(file_name)
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "Polygon":
                continue
            props = feature.get("properties", {})
            if predicate and not predicate(props):
                continue
            mat_name = surface_material_name(prefix or mat_prefix, props)
            if mat_name not in MATERIALS:
                mat_name = mat_prefix
            grouped.setdefault((feature_tile_key(feature, origin), mat_name), []).append((feature, file_name))

    count = 0
    for (tile_key, mat_name), items in grouped.items():
        polygon_rings = []
        for feature, _file_name in items:
            rings = polygon_to_point_rings(feature.get("geometry", {}).get("coordinates", []), origin)
            if rings:
                rings = add_cut_holes_to_rings(rings, cut_polygons)
                polygon_rings.append(rings)
                count += 1
        obj_name = f"{collection_name}_{tile_key}_{safe_name(mat_name)}"
        if simple_mesh:
            mesh, _face_count = build_simple_polygon_rings_mesh(obj_name, polygon_rings, z=z)
        else:
            mesh, _face_count = build_planar_union_mesh(
                obj_name,
                polygon_rings,
                z=z,
                merge_precision=max(0.001, merge_distance or 0.001),
            )
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["source_file"] = ", ".join(sorted(set(source_files)))
        obj["feature_count"] = int(len(items))
        obj["semantic_layer"] = collection_name
        if collection_name == "Road_markings":
            make_no_shadow_object(obj)
        add_tile_object(obj, collection_name, tile_key)
    return count


def import_multi_polygon_layers_by_z(
    decoded_dir,
    origin,
    specs,
    collection_name,
    mat_prefix,
    z_func,
    merge_distance=0.0,
    cut_file_names=None,
    simple_mesh=False,
):
    grouped = {}
    source_files = []
    cut_polygons = collect_cut_polygons(decoded_dir, origin, cut_file_names or []) if cut_file_names else []
    for spec in specs:
        file_name = spec[0]
        prefix = spec[1] if len(spec) > 1 else mat_prefix
        predicate = spec[2] if len(spec) > 2 else None
        source_files.append(file_name)
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "Polygon":
                continue
            props = feature.get("properties", {})
            if predicate and not predicate(props):
                continue
            mat_name = surface_material_name(prefix or mat_prefix, props)
            if mat_name not in MATERIALS:
                mat_name = mat_prefix
            z = round(float(z_func(feature, props, file_name)), 3)
            grouped.setdefault((feature_tile_key(feature, origin), mat_name, z), []).append((feature, file_name))

    count = 0
    for (tile_key, mat_name, z), items in grouped.items():
        polygon_rings = []
        for feature, _file_name in items:
            rings = polygon_to_point_rings(feature.get("geometry", {}).get("coordinates", []), origin)
            if rings:
                rings = add_cut_holes_to_rings(rings, cut_polygons)
                polygon_rings.append(rings)
                count += 1
        suffix = "flat" if abs(z) < 1e-6 else f"z{str(z).replace('-', 'm').replace('.', '_')}"
        obj_name = f"{collection_name}_{tile_key}_{safe_name(mat_name)}_{suffix}"
        if simple_mesh:
            mesh, _face_count = build_simple_polygon_rings_mesh(obj_name, polygon_rings, z=z)
        else:
            mesh, _face_count = build_planar_union_mesh(
                obj_name,
                polygon_rings,
                z=z,
                merge_precision=max(0.001, merge_distance or 0.001),
            )
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["source_file"] = ", ".join(sorted(set(source_files)))
        obj["feature_count"] = int(len(items))
        obj["semantic_layer"] = collection_name
        obj["layer_z"] = float(z)
        add_tile_object(obj, collection_name, tile_key)
    return count


def is_road_island(props):
    sublayer = str(props.get("db_sublayer", ""))
    text = sublayer.lower()
    return "polygon_grey" in text or text.startswith("physicalbarrier")


def is_pedestrian_crossing(props):
    sublayer = str(props.get("db_sublayer", "")).lower()
    style = str(props.get("marking_style", "")).lower()
    return "pedestrian_crossing" in sublayer or style == "pedestrian_crossing"


def is_road_marking_area(props):
    sublayer = str(props.get("db_sublayer", "")).lower()
    style = str(props.get("marking_style", "")).lower()
    return (
        "pedestrian_crossing" in sublayer
        or "save_island_strokes" in sublayer
        or style in {"pedestrian_crossing", "safety_island"}
    )


def is_base_quarter(props):
    sublayer = str(props.get("db_sublayer", ""))
    return sublayer in {"Supplementary_quarter", "Administrative_quarter"}


def import_raster_tiles(decoded_dir):
    manifest_path = None
    for name in ("raster-reference.json", "raster-2gis-tiles.json", "raster-yandex-tiles.json"):
        candidate = decoded_dir / name
        if candidate.exists():
            manifest_path = candidate
            break
    if not manifest_path:
        print("No raster manifest found; skipping raster reference.")
        return 0
    manifest = read_json(manifest_path, None)
    if not manifest:
        print(f"Raster manifest is empty or invalid: {manifest_path.name}")
        return 0
    provider = manifest.get("provider") or manifest_path.stem
    print(f"Importing raster reference from {manifest_path.name} ({provider}).")
    col_name = "Raster_reference"
    count = 0
    for index, tile in enumerate(manifest.get("tiles", [])):
        if not tile.get("download", {}).get("ok"):
            continue
        image_path = decoded_dir / tile["local_file"]
        if not image_path.exists():
            continue
        bounds = tile["bounds_local_m"]
        min_x, max_x = bounds["minX"], bounds["maxX"]
        min_y, max_y = bounds["minY"], bounds["maxY"]
        verts = [
            (min_x, min_y, -0.08),
            (max_x, min_y, -0.08),
            (max_x, max_y, -0.08),
            (min_x, max_y, -0.08),
        ]
        faces = [(0, 1, 2, 3)]
        mesh = bpy.data.meshes.new(f"raster_tile_{index}_mesh")
        mesh.from_pydata(verts, [], faces)
        mesh.uv_layers.new(name="UVMap")
        uv_data = mesh.uv_layers.active.data
        for uv, value in zip(uv_data, [(0, 0), (1, 0), (1, 1), (0, 1)]):
            uv.uv = value
        mesh.update()
        obj = bpy.data.objects.new(f"raster_z{tile['z']}_{tile['x']}_{tile['y']}", mesh)
        obj.data.materials.append(image_material(f"raster_{tile['z']}_{tile['x']}_{tile['y']}", image_path))
        add_object(obj, col_name)
        count += 1
    return count


def interpolate_2d(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def dashed_polyline_segments(points, dash_length=3.0, gap_length=3.5):
    if len(points) < 2:
        return []
    segments = []
    current_dash = []
    drawing = True
    remaining = dash_length
    cursor = points[0]
    if drawing:
        current_dash.append(cursor)

    for target in points[1:]:
        segment_start = cursor
        segment_len = distance_2d(segment_start, target)
        travelled = 0.0
        while segment_len - travelled > 1e-6:
            step = min(remaining, segment_len - travelled)
            travelled += step
            t = travelled / segment_len if segment_len else 1.0
            cursor = interpolate_2d(segment_start, target, t)
            if drawing:
                current_dash.append(cursor)
            remaining -= step
            if remaining <= 1e-6:
                if drawing and len(current_dash) >= 2:
                    segments.append(current_dash)
                drawing = not drawing
                remaining = dash_length if drawing else gap_length
                current_dash = [cursor] if drawing else []
        cursor = target

    if drawing and len(current_dash) >= 2:
        segments.append(current_dash)
    return segments


def normalized_2d(point):
    length = math.hypot(point[0], point[1])
    if length <= 1e-9:
        return (0.0, 0.0)
    return (point[0] / length, point[1] / length)


def segment_normal(a, b):
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    return normalized_2d((-dy, dx))


def offset_polyline(points, offset):
    if len(points) < 2:
        return []
    result = []
    last_index = len(points) - 1
    for index, point in enumerate(points):
        normals = []
        if index > 0:
            normals.append(segment_normal(points[index - 1], point))
        if index < last_index:
            normals.append(segment_normal(point, points[index + 1]))
        nx = sum(normal[0] for normal in normals)
        ny = sum(normal[1] for normal in normals)
        normal = normalized_2d((nx, ny))
        if normal == (0.0, 0.0) and normals:
            normal = normals[0]
        result.append((point[0] + normal[0] * offset, point[1] + normal[1] * offset))
    return result


def marking_material_name(style):
    return "road_marking_crossing"


def marking_width(style):
    base = {
        "broken": 0.035,
        "solid": 0.045,
        "double": 0.030,
        "stop": 0.045,
        "stop_line": 0.250,
        "parking_places": 0.030,
        "safety_island": 0.035,
        "pedestrian_crossing": 0.045,
    }.get(style, 0.040)
    return base * MARKING_WIDTH_SCALE * 2.0


def flat_line_segment_ring(a, b, width):
    if distance_2d(a, b) <= 1e-6:
        return None
    nx, ny = segment_normal(a, b)
    half = width * 0.5
    return [
        (a[0] + nx * half, a[1] + ny * half),
        (b[0] + nx * half, b[1] + ny * half),
        (b[0] - nx * half, b[1] - ny * half),
        (a[0] - nx * half, a[1] - ny * half),
    ]


def append_flat_polyline_rings(polygon_rings, points, width):
    added = 0
    for a, b in zip(points, points[1:]):
        ring = flat_line_segment_ring(a, b, width)
        if ring:
            polygon_rings.append([ring])
            added += 1
    return added


def import_marking_lines(decoded_dir, origin):
    global _GROUND_ROAD_ITEMS_FOR_Z
    data = read_json(decoded_dir / "rofl-roadMarksFinal.geojson", None)
    if data is None:
        data = read_json(decoded_dir / "rofl-immersiveLine.geojson", {"features": []})
    road_items = collect_polygon_items(decoded_dir, origin, ["rofl-roadShape.geojson"], is_road_fill)
    _GROUND_ROAD_ITEMS_FOR_Z = [item for item in road_items if abs(road_layer_z(item[3])) < 0.1]
    grouped = {}
    styles_seen = set()
    feature_count = 0
    for index, feature in enumerate(data.get("features", [])):
        geom = feature.get("geometry", {})
        if geom.get("type") != "LineString":
            continue
        props = feature.get("properties", {})
        style = props.get("marking_style") or "other"
        styles_seen.add(str(style))
        width = marking_width(style)
        coords = geom.get("coordinates", [])
        if len(coords) < 2:
            continue
        points = [local_xy(coord[0], coord[1], origin) for coord in coords]
        tile_key = feature_tile_key(feature, origin)
        if style == "broken":
            for segment in dashed_polyline_segments(points):
                z = round(float(inferred_marking_layer_z(segment, props, road_items)), 3)
                polygon_rings = grouped.setdefault((tile_key, z), [])
                feature_count += append_flat_polyline_rings(polygon_rings, segment, width)
        elif style == "double":
            for offset in (-0.65, 0.65):
                line = offset_polyline(points, offset)
                z = round(float(inferred_marking_layer_z(line, props, road_items)), 3)
                polygon_rings = grouped.setdefault((tile_key, z), [])
                feature_count += append_flat_polyline_rings(polygon_rings, line, width)
        else:
            z = round(float(inferred_marking_layer_z(points, props, road_items)), 3)
            polygon_rings = grouped.setdefault((tile_key, z), [])
            feature_count += append_flat_polyline_rings(polygon_rings, points, width)

    if not grouped:
        return 0
    for (tile_key, z), polygon_rings in grouped.items():
        suffix = "flat" if abs(z - MARKING_AREA_Z) < 1e-6 else f"z{str(z).replace('-', 'm').replace('.', '_')}"
        obj_name = f"Road_markings_lines_{tile_key}_{suffix}"
        mesh, _face_count = build_simple_polygon_rings_mesh(obj_name, polygon_rings, z=z)
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(marking_material_name("line")))
        obj["marking_style"] = ", ".join(sorted(styles_seen))
        obj["feature_count"] = int(len(polygon_rings))
        make_no_shadow_object(obj)
        add_tile_object(obj, "Road_markings", tile_key)
    return feature_count


def add_rect(verts, faces, x1, y1, x2, y2, z):
    base = len(verts)
    verts.extend([(x1, y1, z), (x2, y1, z), (x2, y2, z), (x1, y2, z)])
    faces.append((base, base + 1, base + 2, base + 3))


def add_tri(verts, faces, points, z):
    base = len(verts)
    verts.extend((x, y, z) for x, y in points)
    faces.append(tuple(range(base, base + len(points))))


def create_marking_symbol_mesh(name, style, lane_direction=None, size=1.0):
    if style == "parking_handicapped":
        half = 1.1
        verts = [(-half, -half, MARKING_POINT_Z), (half, -half, MARKING_POINT_Z), (half, half, MARKING_POINT_Z), (-half, half, MARKING_POINT_Z)]
        faces = [(0, 1, 2, 3)]
    else:
        verts = []
        faces = []
        lane = int(lane_direction or 2)
        z = MARKING_POINT_Z

        def straight():
            add_rect(verts, faces, -0.18, -2.05, 0.18, 1.0, z)
            add_tri(verts, faces, [(0.0, 2.05), (-0.55, 0.9), (0.55, 0.9)], z)

        def right():
            add_rect(verts, faces, -0.18, -2.05, 0.18, 0.35, z)
            add_rect(verts, faces, -0.02, 0.0, 0.85, 0.36, z)
            add_tri(verts, faces, [(1.35, 0.18), (0.75, -0.35), (0.75, 0.71)], z)

        def left():
            add_rect(verts, faces, -0.18, -2.05, 0.18, 0.35, z)
            add_rect(verts, faces, -0.85, 0.0, 0.02, 0.36, z)
            add_tri(verts, faces, [(-1.35, 0.18), (-0.75, 0.71), (-0.75, -0.35)], z)

        if lane in {2}:
            straight()
        elif lane in {4, 64, 16}:
            right()
        elif lane in {8, 128, 32, 1024}:
            left()
        elif lane in {6}:
            straight()
            right()
        elif lane in {10, 1026}:
            straight()
            left()
        elif lane in {12}:
            left()
            right()
        elif lane in {14}:
            straight()
            left()
            right()
        else:
            straight()
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], faces)
    finalize_mesh(mesh, recalc_normals=False, force_up=True)
    return mesh


def import_marking_points(decoded_dir, origin):
    global _GROUND_ROAD_ITEMS_FOR_Z
    data = read_json(decoded_dir / "rofl-roadMarksFinal.geojson", None)
    if data is None:
        data = read_json(decoded_dir / "rofl-roadMarkingPoint.geojson", {"features": []})
    features = data.get("features", [])
    if not features:
        return 0
    road_items = collect_polygon_items(decoded_dir, origin, ["rofl-roadShape.geojson"], is_road_fill)
    _GROUND_ROAD_ITEMS_FOR_Z = [item for item in road_items if abs(road_layer_z(item[3])) < 0.1]
    source_cache = {}
    root = collection("Road_markings")
    count = 0
    for index, feature in enumerate(features):
        geom = feature.get("geometry", {})
        if geom.get("type") != "Point":
            continue
        props = feature.get("properties", {})
        style = props.get("marking_style") or "point_marking"
        lane_direction = props.get("db_lane_directions") if style == "lane_direction" else None
        source_key = f"{style}_{lane_direction or 'default'}"
        if source_key not in source_cache:
            mesh = create_marking_symbol_mesh(f"point_marking_src_{safe_name(source_key)}", style, lane_direction)
            src_obj = bpy.data.objects.new(f"point_marking_src_{safe_name(source_key)}", mesh)
            src_obj.data.materials.append(material("road_marking_arrow"))
            make_no_shadow_object(src_obj)
            source_cache[source_key] = src_obj
            data_collection(f"Marking_src_{safe_name(source_key)}").objects.link(src_obj)
        lon, lat, *_rest = geom.get("coordinates", [None, None])
        if lon is None or lat is None:
            continue
        x, y = local_xy(lon, lat, origin)
        z = inferred_marking_layer_z([(x, y)], props, road_items) + MARKING_POINT_Z
        obj = bpy.data.objects.new(f"point_marking_{safe_name(style)}_{index}", None)
        obj.empty_display_type = "PLAIN_AXES"
        obj.empty_display_size = 0.04
        obj.instance_type = "COLLECTION"
        obj.instance_collection = data_collection(f"Marking_src_{safe_name(source_key)}")
        obj.location = (x, y, z)
        obj.rotation_euler[2] = math.radians(props.get("db_rotation_angle") or 0.0)
        make_no_shadow_object(obj)
        obj["marking_style"] = style
        obj["db_lane_directions"] = int(lane_direction or 0)
        child_collection(root.name, f"Marking_points_{safe_name(source_key)}").objects.link(obj)
        count += 1
    return count


def import_line_strips(decoded_dir, origin, specs, collection_name, default_width=0.35, z=0.025):
    grouped = {}
    count = 0
    for spec in specs:
        file_name = spec[0]
        mat_name = spec[1]
        predicate = spec[2] if len(spec) > 2 else None
        width = spec[3] if len(spec) > 3 else default_width
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "LineString":
                continue
            props = feature.get("properties", {})
            if predicate and not predicate(props):
                continue
            coords = geom.get("coordinates", [])
            if len(coords) < 2:
                continue
            points = [local_xy(coord[0], coord[1], origin) for coord in coords]
            rings = []
            added = append_flat_polyline_rings(rings, points, width)
            if added:
                tile_key = feature_tile_key(feature, origin)
                grouped.setdefault((tile_key, mat_name), []).extend(rings)
                count += 1
    for (tile_key, mat_name), polygon_rings in grouped.items():
        obj_name = f"{collection_name}_{tile_key}_{safe_name(mat_name)}"
        mesh, _face_count = build_simple_polygon_rings_mesh(obj_name, polygon_rings, z=z)
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["feature_count"] = int(len(polygon_rings))
        add_tile_object(obj, collection_name, tile_key)
    return count


def import_line_strips_by_z(decoded_dir, origin, specs, collection_name, z_func, default_width=0.35):
    grouped = {}
    count = 0
    for spec in specs:
        file_name = spec[0]
        mat_name = spec[1]
        predicate = spec[2] if len(spec) > 2 else None
        width = spec[3] if len(spec) > 3 else default_width
        data = read_json(decoded_dir / file_name, {"features": []})
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "LineString":
                continue
            props = feature.get("properties", {})
            if predicate and not predicate(props):
                continue
            coords = geom.get("coordinates", [])
            if len(coords) < 2:
                continue
            points = [local_xy(coord[0], coord[1], origin) for coord in coords]
            rings = []
            added = append_flat_polyline_rings(rings, points, width)
            if added:
                z = round(float(z_func(feature, props, file_name)), 3)
                tile_key = feature_tile_key(feature, origin)
                grouped.setdefault((tile_key, mat_name, z), []).extend(rings)
                count += 1
    for (tile_key, mat_name, z), polygon_rings in grouped.items():
        suffix = "flat" if abs(z) < 1e-6 else f"z{str(z).replace('-', 'm').replace('.', '_')}"
        obj_name = f"{collection_name}_{tile_key}_{safe_name(mat_name)}_{suffix}"
        mesh, _face_count = build_simple_polygon_rings_mesh(obj_name, polygon_rings, z=z)
        if not mesh:
            continue
        obj = bpy.data.objects.new(obj_name, mesh)
        obj.data.materials.append(material(mat_name))
        obj["feature_count"] = int(len(polygon_rings))
        obj["layer_z"] = float(z)
        add_tile_object(obj, collection_name, tile_key)
    return count


def bridge_base_z(feature, props, _file_name):
    z = road_layer_z(props)
    if road_grade_kind(props) == "overpass":
        base = max(z, GRADE_LEVEL_HEIGHT_M)
    else:
        base = GRADE_LEVEL_HEIGHT_M
    return base


def underpass_base_z(_feature, props, _file_name):
    z = road_layer_z(props)
    if road_grade_kind(props) == "tunnel":
        return min(z, -GRADE_LEVEL_HEIGHT_M)
    return -GRADE_LEVEL_HEIGHT_M


def pedestrian_grade_base_z(_feature, _props, file_name):
    if "pedUnderpass" in file_name:
        return -(GRADE_LEVEL_HEIGHT_M + PEDESTRIAN_GRADE_OFFSET_M)
    return GRADE_LEVEL_HEIGHT_M + PEDESTRIAN_GRADE_OFFSET_M


def import_bridge_and_underpass_bases(decoded_dir, origin):
    return import_grade_separation(decoded_dir, origin, True, True, True)


def import_grade_separation(decoded_dir, origin, vehicle_bridges=True, vehicle_underpasses=True, pedestrian=True):
    total = 0
    if vehicle_bridges:
        total += import_multi_polygon_layers_by_z(
            decoded_dir,
            origin,
            [("rofl-bridgeArea.geojson", "bridge_base")],
            "Bridge_bases",
            "bridge_base",
            bridge_base_z,
            merge_distance=0.01,
        )
    if vehicle_underpasses:
        total += import_multi_polygon_layers_by_z(
            decoded_dir,
            origin,
            [("rofl-underpassArea.geojson", "underpass_base")],
            "Underpass_bases",
            "underpass_base",
            underpass_base_z,
            merge_distance=0.01,
        )
    if not pedestrian:
        return total
    ped_base_count = import_multi_polygon_layers_by_z(
        decoded_dir,
        origin,
        [
            ("rofl-pedOverpassBaseArea.geojson", "ped_bridge"),
            ("rofl-pedUnderpassBaseArea.geojson", "ped_underpass"),
        ],
        "Pedestrian_grade_bases",
        "ped_bridge",
        pedestrian_grade_base_z,
        merge_distance=0.01,
    )
    ped_over_count = import_line_strips(
        decoded_dir,
        origin,
        [("rofl-pedestrianOverpass.geojson", "ped_bridge", None, 0.7)],
        "Pedestrian_grade_separation",
        default_width=0.7,
        z=GRADE_LEVEL_HEIGHT_M + PEDESTRIAN_GRADE_OFFSET_M + GRADE_SURFACE_OFFSET_M,
    )
    ped_under_count = import_line_strips(
        decoded_dir,
        origin,
        [("rofl-pedestrianUnderpass.geojson", "ped_underpass", None, 0.7)],
        "Pedestrian_grade_separation",
        default_width=0.7,
        z=-(GRADE_LEVEL_HEIGHT_M + PEDESTRIAN_GRADE_OFFSET_M) + GRADE_SURFACE_OFFSET_M,
    )
    return total + ped_base_count + ped_over_count + ped_under_count


def import_rail_and_routes(decoded_dir, origin):
    def is_bus_line(props):
        return str(props.get("db_sublayer", "")).lower() == "bus_line"

    def is_tourist_route(props):
        return str(props.get("db_sublayer", "")).lower() == "tourist_routes"

    rail_count = import_line_strips(
        decoded_dir,
        origin,
        [("rofl-rail.geojson", "rail", None, 0.55)],
        "Rail",
        default_width=0.55,
        z=0.035,
    )
    route_count = import_line_strips(
        decoded_dir,
        origin,
        [
            ("rofl-other.geojson", "route_bus", is_bus_line, 0.18),
            ("rofl-other.geojson", "route_tourist", is_tourist_route, 0.16),
        ],
        "Transit_routes",
        default_width=0.16,
        z=0.045,
    )
    return rail_count + route_count


def point_label(props):
    for key in ("db_label", "db_label2", "label", "name", "display_name", "db_name"):
        value = props.get(key)
        if value not in (None, ""):
            return str(value)
    return ""


def append_point_marker(verts, faces, x, y, radius, z, shape="circle"):
    if shape == "square":
        base = len(verts)
        verts.extend(
            [
                (x - radius, y - radius, z),
                (x + radius, y - radius, z),
                (x + radius, y + radius, z),
                (x - radius, y + radius, z),
            ]
        )
        faces.append((base, base + 1, base + 2, base + 3))
        return 1
    return append_circle_disc(verts, faces, x, y, radius, z, segments=16)


def import_point_marker_layers(decoded_dir, origin):
    specs = [
        ("rofl-poiPoint.geojson", "poi_marker", 0.22, "circle"),
        ("ald-combined.geojson", "poi_marker", 0.28, "circle"),
        ("rofl-parkingPoint.geojson", "parking_marker", 0.20, "square"),
        ("rofl-transportStopPoint.geojson", "transport_marker", 0.26, "square"),
        ("rofl-floorPoint.geojson", "floor_marker", 0.18, "circle"),
        ("rofl-sightPoint.geojson", "poi_marker", 0.24, "circle"),
        ("rofl-monumentPoint.geojson", "poi_marker", 0.24, "circle"),
        ("rofl-recreationPoint.geojson", "poi_marker", 0.22, "circle"),
    ]
    total = 0
    for file_name, mat_name, radius, shape in specs:
        data = read_json(decoded_dir / file_name, {"features": []})
        verts = []
        faces = []
        count = 0
        for feature in data.get("features", []):
            geom = feature.get("geometry", {})
            if geom.get("type") != "Point":
                continue
            lon, lat, *_rest = geom.get("coordinates", [None, None])
            if lon is None or lat is None:
                continue
            x, y = local_xy(lon, lat, origin)
            count += append_point_marker(verts, faces, x, y, radius, 0.09, shape=shape)
        if not faces:
            continue
        mesh = bpy.data.meshes.new(f"{safe_name(file_name)}_markers_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh, recalc_normals=False, force_up=True, merge_distance=0.001)
        obj = bpy.data.objects.new(f"{Path(file_name).stem}_markers", mesh)
        obj.data.materials.append(material(mat_name))
        obj["source_file"] = file_name
        obj["feature_count"] = count
        add_object(obj, "Map_points")
        total += count
    return total


def import_label_text(decoded_dir, origin, max_labels=1800):
    specs = [
        ("rofl-labelPoint.geojson", 0.65, 0.18),
        ("ald-combined.geojson", 0.85, 0.22),
    ]
    root = collection("Map_labels")
    count = 0
    for file_name, size, z in specs:
        data = read_json(decoded_dir / file_name, {"features": []})
        child = child_collection(root.name, f"Labels_{safe_name(Path(file_name).stem)}")
        for index, feature in enumerate(data.get("features", [])):
            if count >= max_labels:
                return count
            geom = feature.get("geometry", {})
            if geom.get("type") != "Point":
                continue
            props = feature.get("properties", {})
            text = point_label(props)
            if not text:
                continue
            lon, lat, *_rest = geom.get("coordinates", [None, None])
            if lon is None or lat is None:
                continue
            x, y = local_xy(lon, lat, origin)
            curve = bpy.data.curves.new(f"label_{safe_name(text, 'text', 32)}_{index}", "FONT")
            curve.body = text[:80]
            curve.align_x = "CENTER"
            curve.align_y = "CENTER"
            curve.size = size
            curve.extrude = 0.0
            obj = bpy.data.objects.new(f"label_{safe_name(text, 'text', 32)}_{index}", curve)
            obj.location = (x, y, z)
            obj.rotation_euler[0] = 0.0
            obj.data.materials.append(material("label_text"))
            obj["source_file"] = file_name
            obj["db_sublayer"] = props.get("db_sublayer") or ""
            child.objects.link(obj)
            count += 1
    return count


def append_circle_disc(verts, faces, x, y, radius, z, segments=32):
    if radius <= 0.0:
        return 0
    base = len(verts)
    verts.append((x, y, z))
    for index in range(segments):
        angle = math.tau * index / segments
        verts.append((x + math.cos(angle) * radius, y + math.sin(angle) * radius, z))
    for index in range(segments):
        faces.append((base, base + 1 + index, base + 1 + ((index + 1) % segments)))
    return 1


def import_site_objects(decoded_dir, origin):
    root = collection("Site_objects")
    count = 0

    fence_data = read_json(decoded_dir / "rofl-other.geojson", {"features": []})
    fence_verts = []
    fence_faces = []
    fence_count = 0
    for feature in fence_data.get("features", []):
        props = feature.get("properties", {})
        if props.get("db_sublayer") != "Fence":
            continue
        coords = feature.get("geometry", {}).get("coordinates", [])
        if len(coords) < 2:
            continue
        points = [local_xy(coord[0], coord[1], origin) for coord in coords]
        for a, b in zip(points, points[1:]):
            if distance_2d(a, b) <= 0.01:
                continue
            base = len(fence_verts)
            fence_verts.extend(
                [
                    (a[0], a[1], 0.0),
                    (b[0], b[1], 0.0),
                    (b[0], b[1], 2.0),
                    (a[0], a[1], 2.0),
                ]
            )
            fence_faces.append((base, base + 1, base + 2, base + 3))
        fence_count += 1
    if fence_count:
        fence_mesh = bpy.data.meshes.new("Fence_walls_mesh")
        fence_mesh.from_pydata(fence_verts, [], fence_faces)
        finalize_mesh(fence_mesh, recalc_normals=True, force_up=False, merge_distance=0.001)
        fence_obj = bpy.data.objects.new("Fence_walls_2m", fence_mesh)
        fence_obj.data.materials.append(material("fence"))
        fence_obj["feature_count"] = fence_count
        root.objects.link(fence_obj)
        count += fence_count

    kiosk_data = read_json(decoded_dir / "rofl-kioskArea.geojson", None)
    if kiosk_data is None:
        kiosk_data = read_json(decoded_dir / "rofl-miscArea.geojson", {"features": []})
    verts = []
    faces = []
    kiosk_count = 0
    for feature in kiosk_data.get("features", []):
        props = feature.get("properties", {})
        if props.get("db_sublayer") != "Kiosk":
            continue
        geom = feature.get("geometry", {})
        if geom.get("type") != "Polygon":
            continue
        height = (props.get("db_height") or 300) / 100.0
        kiosk_count += append_polygon_faces(verts, faces, geom.get("coordinates", []), origin, z=0.0, height=max(1.0, height))
    if faces:
        mesh = bpy.data.meshes.new("Kiosks_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh, recalc_normals=True, force_up=False, merge_distance=0.001)
        kiosk_obj = bpy.data.objects.new("Kiosks", mesh)
        kiosk_obj.data.materials.append(material("site_object"))
        kiosk_obj["feature_count"] = kiosk_count
        root.objects.link(kiosk_obj)
        count += kiosk_count

    fountain_data = read_json(decoded_dir / "rofl-fountainPoint.geojson", {"features": []})
    water_verts = []
    water_faces = []
    water_count = 0
    for feature in fountain_data.get("features", []):
        props = feature.get("properties", {})
        if props.get("db_sublayer") != "Low_zoom_sight" or props.get("db_object_class") != "fountain":
            continue
        geom = feature.get("geometry", {})
        if geom.get("type") != "Point":
            continue
        lon, lat, *_rest = geom.get("coordinates", [None, None])
        if lon is None or lat is None:
            continue
        x, y = local_xy(lon, lat, origin)
        model_type = props.get("db_model_type")
        radius = 1.25
        if model_type == 55:
            radius = 2.4
        elif model_type == 28:
            radius = 1.45
        water_count += append_circle_disc(water_verts, water_faces, x, y, radius, 0.055, segments=36)
    if water_faces:
        water_mesh = bpy.data.meshes.new("Fountain_static_water_mesh")
        water_mesh.from_pydata(water_verts, [], water_faces)
        finalize_mesh(water_mesh, recalc_normals=True, force_up=True, merge_distance=0.001)
        water_obj = bpy.data.objects.new("Fountain_static_water", water_mesh)
        water_obj.data.materials.append(material("fountain_water"))
        water_obj["feature_count"] = water_count
        root.objects.link(water_obj)
        count += water_count

    return count


def corrected_model_scale(raw_scale, divisor):
    scale = raw_scale or 1.0
    if scale > 20.0:
        return scale / max(1.0, divisor)
    return scale


def model_scale_multiplier(row):
    src = str(row.get("model_src", "")).lower()
    local_file = str(row.get("local_model_file", "")).lower()
    double_size_tokens = (
        "bench1",
        "bench2",
        "bench3",
        "bench4",
        "slide2",
        "slide3",
        "scene1",
        "scene2",
        "busstation",
        "fountain",
    )
    if any(token in src for token in double_size_tokens):
        return 2.0
    if any(token in local_file for token in ("busstation", "fountain")):
        return 2.0
    return 1.0


def model_rotation_offset(row):
    src = str(row.get("model_src", "")).lower()
    if "busstation" in src:
        return math.radians(8.0)
    return 0.0


def model_position_offset(row):
    src = str(row.get("model_src", "")).lower()
    local_file = str(row.get("local_model_file", "")).lower()
    if src.startswith("15/") or "/15/" in local_file or "\\15\\" in local_file:
        return 0.0, 5.0
    return 0.0, 0.0


def is_vegetation_model_source(source_key):
    key = str(source_key).lower()
    return any(
        token in key
        for token in (
            "tree",
            "pine",
            "bush",
            "apple",
            "appletree",
            "birch",
            "deciduous",
            "narrowleaf",
            "siren",
            "lilac",
            "spruce",
            "lodtree",
            "lodbush",
        )
    )


def is_unique_building_model_source(source_key):
    key = str(source_key).lower().replace("\\", "/")
    name = Path(key).name
    return key.startswith("15/") or "/15/" in key or name.startswith("15_")


def proxy_material_for_model_source(source_key):
    if is_vegetation_model_source(source_key):
        return "tree_model"
    return None


def make_shadow_safe_object(obj):
    obj.hide_render = False
    for attr in ("visible_camera", "visible_diffuse", "visible_glossy", "visible_shadow"):
        if hasattr(obj, attr):
            setattr(obj, attr, True)
    if hasattr(obj, "cycles_visibility"):
        obj.cycles_visibility.camera = True
        obj.cycles_visibility.shadow = True
        obj.cycles_visibility.diffuse = True
        obj.cycles_visibility.glossy = True


def material_base_color_and_texture(mat):
    color = tuple(mat.diffuse_color[:4]) if mat else (0.8, 0.8, 0.8, 1.0)
    texture = None
    if not mat or not mat.use_nodes:
        return color[:3] + (1.0,), texture
    nodes = mat.node_tree.nodes
    for node_name in ("Principled BSDF", "Emission", "Translucent BSDF"):
        node = nodes.get(node_name)
        if not node:
            continue
        input_name = "Base Color" if node_name == "Principled BSDF" else "Color"
        if input_name in node.inputs:
            value = node.inputs[input_name].default_value
            color = (value[0], value[1], value[2], 1.0)
            if node.inputs[input_name].is_linked:
                source = node.inputs[input_name].links[0].from_node
                if getattr(source, "image", None):
                    texture = source.image
    if texture is None:
        for node in nodes:
            if getattr(node, "image", None):
                texture = node.image
                break
    return color[:3] + (1.0,), texture


def force_principled_material(mat):
    if not mat:
        return
    color, texture = material_base_color_and_texture(mat)
    mat.diffuse_color = color
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    output.location = (260, 0)
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (0, 0)
    links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Alpha"].default_value = 1.0
    if "Roughness" in bsdf.inputs:
        bsdf.inputs["Roughness"].default_value = 0.72
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = 0.0
    if texture:
        tex = nodes.new("ShaderNodeTexImage")
        tex.location = (-260, 80)
        tex.image = texture
        links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    mat.blend_method = "OPAQUE"
    if hasattr(mat, "shadow_method"):
        mat.shadow_method = "OPAQUE"


def make_shadow_safe_material(mat):
    if not mat:
        return
    force_principled_material(mat)
    mat.blend_method = "OPAQUE"
    if hasattr(mat, "shadow_method"):
        mat.shadow_method = "OPAQUE"
    if hasattr(mat, "show_transparent_back"):
        mat.show_transparent_back = False
    if hasattr(mat, "use_screen_refraction"):
        mat.use_screen_refraction = False
    mat.diffuse_color = tuple(mat.diffuse_color[:3]) + (1.0,)
    bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.use_nodes else None
    if bsdf:
        bsdf.inputs["Alpha"].default_value = 1.0
        if "Roughness" in bsdf.inputs:
            bsdf.inputs["Roughness"].default_value = max(bsdf.inputs["Roughness"].default_value, 0.65)


def material_color(mat):
    color, _texture = material_base_color_and_texture(mat)
    return color


def opaque_render_material(mat):
    if not mat:
        return material("model_object")
    name = f"{mat.name}_opaque_render"
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    color = material_color(mat)
    safe = bpy.data.materials.new(name)
    safe.diffuse_color = color
    safe.use_nodes = True
    nodes = safe.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = color
        bsdf.inputs["Alpha"].default_value = 1.0
        if "Roughness" in bsdf.inputs:
            bsdf.inputs["Roughness"].default_value = 0.72
        if "Metallic" in bsdf.inputs:
            bsdf.inputs["Metallic"].default_value = 0.0
    make_shadow_safe_material(safe)
    return safe


def import_model_source(model_path, source_key):
    source_col_name = f"Model_src_{safe_name(source_key, 'model', 80)}"
    source_col = data_collection(source_col_name)
    if len(source_col.objects) > 0:
        return source_col
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(model_path))
    imported = [obj for obj in bpy.context.scene.objects if obj not in before]
    for obj in imported:
        unlink_from_all_collections(obj)
        source_col.objects.link(obj)
        obj.location = (0.0, 0.0, 0.0)
        obj.rotation_euler = (0.0, 0.0, 0.0)
        obj.scale = (1.0, 1.0, 1.0)
        make_shadow_safe_object(obj)
        if getattr(obj, "data", None) and hasattr(obj.data, "materials"):
            for mat in obj.data.materials:
                make_shadow_safe_material(mat)
    return source_col


def create_model_source_previews(source_cache, decoded_dir, origin):
    if not source_cache:
        return
    bounds = collect_local_bounds(decoded_dir, origin) or {"min_x": 0.0, "min_y": 0.0}
    root = collection("Model_sources_2GIS")
    spacing = 8.0
    base_x = bounds["min_x"]
    base_y = bounds["min_y"] - 25.0
    preview_z = -3.0
    for source_index, (source_key, source_col) in enumerate(sorted(source_cache.items())):
        preview_col = child_collection(root.name, f"Model_source_edit_{safe_name(source_key, 'model', 80)}")
        if len(preview_col.objects) > 0:
            continue
        offset = Vector(
            (
                base_x + (source_index % 8) * spacing,
                base_y - (source_index // 8) * spacing,
                preview_z,
            )
        )
        for obj in source_col.objects:
            dup = obj.copy()
            dup.data = getattr(obj, "data", None)
            dup.animation_data_clear()
            dup.parent = None
            matrix = obj.matrix_world.copy()
            matrix.translation = matrix.translation + offset
            dup.matrix_world = matrix
            dup["source_model"] = source_key
            preview_col.objects.link(dup)


def import_model_instances(decoded_dir, origin, large_model_scale_divisor=100.0):
    placements = read_json(decoded_dir / "2gis-model-placements.json", {})
    rows = placements.get("placements", []) if isinstance(placements, dict) else []
    source_cache = {}
    count = 0
    for index, row in enumerate(rows):
        local_file = row.get("local_model_file")
        # If there is no local model file, try to create a point placeholder instance
        if not local_file:
            src = str(row.get("model_src", "") or "")
            if src.startswith("placeholder:"):
                kind = src.split(":", 1)[1]
                size = point_candidate_size(kind)
                source_key = f"placeholder:{kind}"
                if source_key not in source_cache:
                    source_cache[source_key] = point_source_collection(kind, size)
                source_col = source_cache[source_key]
                x = row.get("local_x_m")
                y = row.get("local_y_m")
                if x is None or y is None:
                    x, y = local_xy(row.get("lon"), row.get("lat"), origin)
                angle = math.radians(point_rotation_degrees(kind, row.get("properties", {}) if isinstance(row.get("properties", {}), dict) else {}))
                scale = 1.0 * point_candidate_size(kind)
                obj = bpy.data.objects.new(f"model_placeholder_{safe_name(kind)}_{index}", None)
                obj.empty_display_type = "PLAIN_AXES"
                obj.empty_display_size = 0.05
                obj.instance_type = "COLLECTION"
                obj.instance_collection = source_col
                obj.location = (x, y, 0.0)
                obj.rotation_euler[2] = angle
                obj.scale = (scale, scale, scale)
                make_shadow_safe_object(obj)
                obj["model_src"] = src
                obj["local_model_file"] = None
                add_tile_object(obj, "Models_2GIS", tile_key_for_point((x, y), "tile_models"))
                count += 1
                continue
            else:
                continue
        model_path = decoded_dir / local_file
        if not model_path.exists():
            continue
        source_key = local_file.replace("\\", "/")
        if source_key not in source_cache:
            source_cache[source_key] = import_model_source(model_path, source_key)
        x = row.get("local_x_m")
        y = row.get("local_y_m")
        if x is None or y is None:
            x, y = local_xy(row.get("lon"), row.get("lat"), origin)
        offset_x, offset_y = model_position_offset(row)
        x += offset_x
        y += offset_y
        angle = (row.get("rotation_angle_rad") or 0.0) + model_rotation_offset(row)
        scale = corrected_model_scale(row.get("scale"), large_model_scale_divisor) * model_scale_multiplier(row)
        obj = bpy.data.objects.new(f"model_{safe_name(Path(local_file).stem)}_{index}", None)
        obj.empty_display_type = "PLAIN_AXES"
        obj.empty_display_size = 0.05
        obj.instance_type = "COLLECTION"
        obj.instance_collection = source_cache[source_key]
        obj.location = (x, y, 0.0)
        obj.rotation_euler[2] = angle
        obj.scale = (scale, scale, scale)
        make_shadow_safe_object(obj)
        obj["model_src"] = str(row.get("model_src", ""))
        obj["local_model_file"] = source_key
        add_tile_object(obj, "Models_2GIS", tile_key_for_point((x, y), "tile_models"))
        count += 1
    create_model_source_previews(source_cache, decoded_dir, origin)
    return count


def fix_existing_model_materials():
    fixed = set()
    for col in bpy.data.collections:
        if not (col.name.startswith("Model_src_") or col.name == "Model_sources_2GIS"):
            continue
        for obj in col.objects:
            make_shadow_safe_object(obj)
            data = getattr(obj, "data", None)
            if not data or not hasattr(data, "materials"):
                continue
            for mat in data.materials:
                if not mat or mat.name in fixed:
                    continue
                make_shadow_safe_material(mat)
                fixed.add(mat.name)
    return len(fixed)


POINT_CANDIDATE_SIZES = {
    "traffic_light": 2.4,
    "gate": 2.0,
    "barrier": 1.4,
    "parking": 0.7,
    "parking_bubble": 0.7,
    "parking_bike": 0.7,
    "transport_stop": 2.6,
    "low_zoom_sight": 1.0,
    "high_zoom_sight": 1.0,
    "new_categories_poi": 1.0,
    "point3dentity": 1.0,
}


def point_candidate_size(kind):
    return POINT_CANDIDATE_SIZES.get(str(kind).lower(), 1.0)


def create_placeholder_mesh(kind, size):
    # Simple tree/bush placeholder
    if kind.startswith(("tree", "bush")):
        radius = 0.45 if kind.startswith("bush") else 0.75
        height = 0.9 if kind.startswith("bush") else 2.8
        z_base = 0.0
        z_mid = height * 0.45
        z_top = height
        sides = 8
        verts = [(0.0, 0.0, z_top)]
        for index in range(sides):
            angle = math.tau * index / sides
            verts.append((math.cos(angle) * radius, math.sin(angle) * radius, z_mid))
        verts.append((0.0, 0.0, z_base))
        top = 0
        bottom = len(verts) - 1
        faces = []
        for index in range(sides):
            current = 1 + index
            nxt = 1 + ((index + 1) % sides)
            faces.append((top, current, nxt))
            faces.append((bottom, nxt, current))
        mesh = bpy.data.meshes.new(f"{kind}_placeholder_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh)
        return mesh

    # Traffic light: small pole with a box on top (simple cuboid)
    k = kind.lower()
    if "traffic" in k or "traffic_light" in k:
        w = max(0.02, size * 0.03)
        h = max(0.6, size * 0.6)
        # pole as thin tall box
        verts = [
            (-w, -w, 0),
            (w, -w, 0),
            (w, w, 0),
            (-w, w, 0),
            (-w, -w, h),
            (w, -w, h),
            (w, w, h),
            (-w, w, h),
        ]
        faces = [
            (0, 1, 2, 3),
            (4, 5, 6, 7),
            (0, 4, 5, 1),
            (1, 5, 6, 2),
            (2, 6, 7, 3),
            (3, 7, 4, 0),
        ]
        mesh = bpy.data.meshes.new(f"{kind}_placeholder_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh)
        return mesh

    # Gate: vertical plate or posts
    if "gate" in k:
        w = max(0.1, size * 0.4)
        h = max(0.6, size * 0.6)
        thickness = max(0.02, size * 0.02)
        verts = [
            (-w / 2, -thickness / 2, 0),
            (w / 2, -thickness / 2, 0),
            (w / 2, thickness / 2, 0),
            (-w / 2, thickness / 2, 0),
            (-w / 2, -thickness / 2, h),
            (w / 2, -thickness / 2, h),
            (w / 2, thickness / 2, h),
            (-w / 2, thickness / 2, h),
        ]
        faces = [
            (0, 1, 2, 3),
            (4, 5, 6, 7),
            (0, 4, 5, 1),
            (1, 5, 6, 2),
            (2, 6, 7, 3),
            (3, 7, 4, 0),
        ]
        mesh = bpy.data.meshes.new(f"{kind}_placeholder_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh)
        return mesh

    # Barrier: low horizontal bar
    if "barrier" in k:
        w = max(0.2, size * 0.5)
        h = max(0.05, size * 0.05)
        d = max(0.02, size * 0.02)
        verts = [
            (-w / 2, -d / 2, 0),
            (w / 2, -d / 2, 0),
            (w / 2, d / 2, 0),
            (-w / 2, d / 2, 0),
            (-w / 2, -d / 2, h),
            (w / 2, -d / 2, h),
            (w / 2, d / 2, h),
            (-w / 2, d / 2, h),
        ]
        faces = [
            (0, 1, 2, 3),
            (4, 5, 6, 7),
            (0, 4, 5, 1),
            (1, 5, 6, 2),
            (2, 6, 7, 3),
            (3, 7, 4, 0),
        ]
        mesh = bpy.data.meshes.new(f"{kind}_placeholder_mesh")
        mesh.from_pydata(verts, [], faces)
        finalize_mesh(mesh)
        return mesh

    return None


def point_source_collection(kind, size):
    col_name = f"Point_src_{kind}"
    col = data_collection(col_name)
    source_root = collection("Point_sources_2GIS")
    if not any(existing.name == col.name for existing in source_root.children):
        try:
            source_root.children.link(col)
        except RuntimeError:
            pass
    if len(col.objects) > 0:
        return col
    mesh = create_placeholder_mesh(kind, size)
    obj = bpy.data.objects.new(f"{kind}_placeholder", mesh)
    if mesh:
        obj.data.materials.append(material("tree_model" if kind.startswith(("tree", "bush")) else "site_object"))
        make_shadow_safe_object(obj)
    else:
        obj.empty_display_type = "PLAIN_AXES"
        obj.empty_display_size = max(0.02, size * 0.03)
    col.objects.link(obj)
    return col


def point_instance_kind(base_kind, props):
    for key in ("db_sublayer", "db_object_class", "db_icon", "marking_style"):
        value = props.get(key)
        if value:
            return safe_name(f"{base_kind}_{value}", base_kind, 90)
    return safe_name(base_kind)


def point_rotation_degrees(base_kind, props):
    raw = props.get("db_model_rotation_angle", props.get("db_rotation_angle", 0.0)) or 0.0
    try:
        angle = float(raw)
    except (TypeError, ValueError):
        angle = 0.0
    sublayer = str(props.get("db_sublayer", "")).lower()
    obj_class = str(props.get("db_object_class", "")).lower()
    if base_kind in {"street_furniture", "lighting", "traffic_control", "transport_stop"}:
        return angle + 180.0
    if obj_class in {"fountain", "stage", "bench"} or "low_zoom_sight" in sublayer:
        return 180.0 - angle
    return angle


def import_point_candidates(decoded_dir, origin):
    assets = read_json(decoded_dir / "2gis-model-assets.json", {})
    unresolved = assets.get("unresolved") or []
    if not unresolved:
        return 0
    root = collection("Point_candidates_2GIS")
    total = 0
    source_cache = {}
    for index, row in enumerate(unresolved):
        coords = row.get("coordinates") or []
        if len(coords) < 2:
            continue
        lon, lat = coords[:2]
        if lon is None or lat is None:
            continue
        sublayer = str(row.get("db_sublayer") or "unresolved_point")
        layer_file = str(row.get("layerFile") or "")
        typed_kind = safe_name(f"{Path(layer_file).stem}_{sublayer}", "unresolved_point", 90)
        size = point_candidate_size(sublayer)
        if typed_kind not in source_cache:
            source_cache[typed_kind] = point_source_collection(typed_kind, size)
        source_col = source_cache[typed_kind]
        target_col = child_collection(root.name, f"Point_candidates_{typed_kind}")
        x, y = local_xy(lon, lat, origin)
        obj = bpy.data.objects.new(f"candidate_{typed_kind}_{index}", None)
        obj.empty_display_type = "PLAIN_AXES"
        obj.empty_display_size = 0.03
        obj.instance_type = "COLLECTION"
        obj.instance_collection = source_col
        obj.location = (x, y, 0.0)
        obj.scale = (size * 0.35, size * 0.35, size * 0.35)
        make_shadow_safe_object(obj)
        obj["instance_kind"] = "unresolved_point_candidate"
        obj["instance_subtype"] = typed_kind
        obj["layer_file"] = layer_file
        obj["db_sublayer"] = sublayer
        obj["reason"] = str(row.get("reason") or "")
        target_col.objects.link(obj)
        total += 1
    return total


def import_decoded_scene(decoded_dir, options=None):
    global _IMPORT_PROGRESS, _IMPORT_TILE_CHUNKS, _TILE_BOUNDS_BY_KEY, _GROUND_ROAD_ITEMS_FOR_Z
    options = options or {}
    decoded_dir = Path(decoded_dir).expanduser().resolve()
    if not decoded_dir.exists():
        raise FileNotFoundError(decoded_dir)
    expected_files = [
        "rofl-roadShape.geojson",
        "rofl-building.geojson",
        "rofl-tileArea.geojson",
        "rofl-immersiveLine.geojson",
        "2gis-model-placements.json",
    ]
    if not any((decoded_dir / file_name).exists() for file_name in expected_files):
        raise FileNotFoundError(f"Decoded folder has no expected 2GIS files: {decoded_dir}")
    stats = {}
    origin = None
    stage_total = 2 + sum(
        1
        for enabled in [
            options.get("clear_existing", False),
            options.get("terrain", True),
            options.get("ground", True),
            options.get("quarters", True),
            options.get("raster", True),
            options.get("roads", True),
            options.get("vehicle_bridges", options.get("bridges", True))
            or options.get("vehicle_underpasses", options.get("bridges", True))
            or options.get("pedestrian_grade", options.get("bridges", True)),
            options.get("paths", True),
            options.get("tiles", True),
            options.get("green", True),
            options.get("forest", True),
            options.get("water", True),
            options.get("indoor", True),
            options.get("buildings", True),
            options.get("markings", True),
            options.get("rail_routes", True),
            options.get("models", True),
            options.get("map_points", True),
            options.get("labels", False),
            options.get("point_candidates", False),
            options.get("site_objects", True),
        ]
        if enabled
    )
    previous_progress = _IMPORT_PROGRESS
    previous_tile_chunks = _IMPORT_TILE_CHUNKS
    previous_tile_bounds = _TILE_BOUNDS_BY_KEY
    log_file = options.get("log_file") or default_import_log_path(decoded_dir)
    progress = ImportProgress("2GIS import", stage_total, log_file)
    _IMPORT_PROGRESS = progress
    _IMPORT_TILE_CHUNKS = bool(options.get("tile_chunks", True))
    progress.begin()
    try:
        if options.get("clear_existing", False):
            progress.step("2GIS import: clearing previous import")
            clear_import_collections()
        progress.step("2GIS import: reading origin")
        origin = find_origin(decoded_dir)
        _TILE_BOUNDS_BY_KEY = build_tile_bounds(decoded_dir, origin) if _IMPORT_TILE_CHUNKS else {}
        bpy.context.scene.unit_settings.system = "METRIC"
        if options.get("terrain", True):
            progress.step("2GIS import: 3D terrain")
            stats["terrain"] = import_terrain_mesh(decoded_dir, origin)
        else:
            reset_terrain_samples()
        if options.get("ground", True):
            progress.step("2GIS import: ground base")
            stats["ground"] = import_ground_base(
                decoded_dir,
                origin,
                cut_water=options.get("ground_cut_water", True),
                cut_roads=options.get("ground_cut_roads", True),
            )
        if options.get("quarters", True):
            progress.step("2GIS import: base quarters")
            stats["quarters"] = import_polygon_layer(
                decoded_dir,
                origin,
                "rofl-adminArea.geojson",
                "Base_quarters",
                "quarter",
                z=-0.025,
                predicate=is_base_quarter,
                merge_distance=0.02,
            )
        if options.get("raster", True):
            progress.step("2GIS import: raster underlay")
            stats["raster"] = import_raster_tiles(decoded_dir)
        if options.get("water", True):
            progress.step("2GIS import: water")
            stats["water"] = import_polygon_layer_single(
                decoded_dir,
                origin,
                "rofl-waterArea.geojson",
                "Water",
                "water",
                z=-0.05,
                merge_distance=0.02,
            )
        if (
            options.get("vehicle_bridges", options.get("bridges", True))
            or options.get("vehicle_underpasses", options.get("bridges", True))
            or options.get("pedestrian_grade", options.get("bridges", True))
        ):
            progress.step("2GIS import: bridges and underpasses")
            grade_count = import_grade_separation(
                decoded_dir,
                origin,
                vehicle_bridges=options.get("vehicle_bridges", options.get("bridges", True)),
                vehicle_underpasses=options.get("vehicle_underpasses", options.get("bridges", True)),
                pedestrian=options.get("pedestrian_grade", options.get("bridges", True)),
            )
            if grade_count:
                stats["grade_separation"] = grade_count
        if options.get("roads", True):
            progress.step("2GIS import: roads")
            stats["roads"] = import_roads(decoded_dir, origin)
        if options.get("markings", True):
            progress.step("2GIS import: road markings")
            line_count = import_marking_lines(decoded_dir, origin)
            point_count = import_marking_points(decoded_dir, origin)
            road_items_for_markings = collect_polygon_items(decoded_dir, origin, ["rofl-roadShape.geojson"], is_road_fill)
            _GROUND_ROAD_ITEMS_FOR_Z = [item for item in road_items_for_markings if abs(road_layer_z(item[3])) < 0.1]
            crossing_count = import_multi_polygon_layers_by_z(
                decoded_dir,
                origin,
                [("rofl-roadMarksFinal.geojson", "road_marking_crossing", is_road_marking_area)],
                "Road_markings",
                "road_marking_crossing",
                lambda feature, props, _file_name: inferred_marking_layer_z(
                    [feature_local_centroid(feature, origin) or (0.0, 0.0)],
                    props,
                    road_items_for_markings,
                ),
                merge_distance=0.02,
                simple_mesh=True,
            )
            island_count = import_multi_polygon_layers(
                decoded_dir,
                origin,
                [
                    ("rofl-immersiveArea.geojson", "road_island", is_road_island),
                    ("rofl-roadShape.geojson", "road_island", is_road_island),
                ],
                "Road_islands",
                "road_island",
                z=0.0,
                merge_distance=0.02,
            )
            stats["markings"] = line_count + point_count + crossing_count + island_count
        if options.get("paths", True):
            progress.step("2GIS import: path fill")
            stats["paths"] = import_multi_polygon_layers(
                decoded_dir,
                origin,
                [("rofl-walkway-surface.geojson", "path_fill")],
                "Path_fill",
                "path_fill",
                z=0.012,
                merge_distance=0.02,
                cut_file_names=["rofl-roadShape.geojson"],
            )
        if options.get("tiles", True):
            progress.step("2GIS import: legacy pedestrian areas")
            stats["tiles"] = import_multi_polygon_layers(
                decoded_dir,
                origin,
                [
                    ("rofl-pedestrianArea.geojson", "tile", is_tile_area_import_candidate),
                ],
                "Pedestrian_areas",
                "tile",
                z=0.01,
                merge_distance=0.02,
            )
        if options.get("green", True):
            progress.step("2GIS import: green surfaces")
            stats["green"] = import_multi_polygon_layers(
                decoded_dir,
                origin,
                [
                    ("rofl-greenRoadbedArea.geojson", "green"),
                ],
                "Green_flat",
                "green",
                z=0.015,
                merge_distance=0.02,
                cut_file_names=["rofl-roadShape.geojson"],
            )
            stats["lawns"] = import_polygon_layer(
                decoded_dir,
                origin,
                "rofl-flowerbedArea.geojson",
                "Lawns",
                "lawn",
                z=0.018,
                merge_distance=0.02,
                cut_file_names=["rofl-roadShape.geojson"],
            )
        if options.get("forest", True):
            progress.step("2GIS import: forest")
            stats["forest"] = import_polygon_layer(
                decoded_dir,
                origin,
                "rofl-forestArea.geojson",
                "Forest",
                "forest",
                z=0.02,
                merge_distance=0.02,
                cut_file_names=["rofl-roadShape.geojson"],
            )
        if options.get("indoor", True):
            progress.step("2GIS import: indoor areas")
            stats["indoor"] = import_polygon_layer(
                decoded_dir,
                origin,
                "rofl-indoorArea.geojson",
                "Indoor_areas",
                "indoor",
                z=0.032,
                merge_distance=0.02,
            )
        if options.get("buildings", True):
            progress.step("2GIS import: buildings")
            stats["buildings"] = import_buildings(decoded_dir, origin, options.get("building_height_scale", 1.0))
        if options.get("rail_routes", True):
            progress.step("2GIS import: rail and routes")
            stats["rail_routes"] = import_rail_and_routes(decoded_dir, origin)
        if options.get("models", True):
            progress.step("2GIS import: 2GIS models")
            stats["models"] = import_model_instances(
                decoded_dir,
                origin,
                options.get("large_model_scale_divisor", 100.0),
            )
        if options.get("map_points", True):
            progress.step("2GIS import: map points")
            stats["map_points"] = import_point_marker_layers(decoded_dir, origin)
        if options.get("labels", False):
            progress.step("2GIS import: labels")
            stats["labels"] = import_label_text(decoded_dir, origin)
        if options.get("point_candidates", False):
            progress.step("2GIS import: point candidates")
            stats["point_candidates"] = import_point_candidates(decoded_dir, origin)
        if options.get("site_objects", True):
            progress.step("2GIS import: site objects")
            stats["site_objects"] = import_site_objects(decoded_dir, origin)
        progress.step("2GIS import: done")
        return decoded_dir, stats
    finally:
        progress.end()
        _IMPORT_PROGRESS = previous_progress
        _IMPORT_TILE_CHUNKS = previous_tile_chunks
        _TILE_BOUNDS_BY_KEY = previous_tile_bounds


def scene_settings(context):
    return context.scene.dgis_importer_settings


def options_from_settings(settings):
    return {
        "clear_existing": settings.clear_existing,
        "tile_chunks": settings.tile_chunks,
        "log_file": settings.last_import_log,
        "terrain": settings.import_terrain,
        "ground": settings.import_ground,
        "quarters": settings.import_quarters,
        "raster": settings.import_raster,
        "roads": settings.import_roads,
        "bridges": settings.import_bridges,
        "vehicle_bridges": settings.import_bridges and settings.import_vehicle_bridges,
        "vehicle_underpasses": settings.import_bridges and settings.import_vehicle_underpasses,
        "pedestrian_grade": settings.import_bridges and settings.import_pedestrian_grade,
        "paths": settings.import_paths,
        "tiles": settings.import_tiles,
        "green": settings.import_green,
        "forest": settings.import_forest,
        "water": settings.import_water,
        "indoor": settings.import_indoor,
        "buildings": settings.import_buildings,
        "markings": settings.import_markings,
        "rail_routes": settings.import_rail_routes,
        "models": settings.import_models,
        "map_points": settings.import_map_points,
        "labels": settings.import_labels,
        "point_candidates": settings.import_point_candidates,
        "site_objects": settings.import_site_objects,
        "building_height_scale": settings.building_height_scale,
        "large_model_scale_divisor": settings.large_model_scale_divisor,
        "ground_cut_water": False,
        "ground_cut_roads": True,
    }


def stats_text(stats):
    return ", ".join(f"{name}: {count}" for name, count in stats.items())


class DgisImporterSettings(PropertyGroup):
    decoded_dir: StringProperty(
        name="Decoded folder",
        subtype="DIR_PATH",
        default=default_decoded_dir_string(),
    )
    clear_existing: BoolProperty(name="Clear existing 2GIS import", default=True)
    tile_chunks: BoolProperty(name="Tile chunk import", default=True)
    open_console_before_import: BoolProperty(name="Open console before import", default=True)
    last_import_log: StringProperty(name="Last import log", subtype="FILE_PATH", default="")
    last_import_stage: StringProperty(name="Last stage", default="")
    import_terrain: BoolProperty(name="3D terrain / DEM", default=True)
    import_ground: BoolProperty(name="Ground base", default=True)
    import_quarters: BoolProperty(name="Base quarters", default=False)
    import_raster: BoolProperty(name="Raster reference", default=True)
    import_roads: BoolProperty(name="Road / parking fill", default=True)
    import_bridges: BoolProperty(name="Grade-separated bases", default=True)
    import_vehicle_bridges: BoolProperty(name="Vehicle bridges", default=True)
    import_vehicle_underpasses: BoolProperty(name="Vehicle underpasses", default=True)
    import_pedestrian_grade: BoolProperty(name="Ped over/under", default=True)
    import_paths: BoolProperty(name="Path fill", default=True)
    import_tiles: BoolProperty(name="Legacy ped areas", default=False)
    import_green: BoolProperty(name="Green flat", default=True)
    import_forest: BoolProperty(name="Forest", default=True)
    import_water: BoolProperty(name="Water", default=True)
    import_indoor: BoolProperty(name="Indoor areas", default=False)
    import_buildings: BoolProperty(name="Extruded buildings", default=True)
    import_markings: BoolProperty(name="Road markings", default=True)
    import_rail_routes: BoolProperty(name="Rail/routes", default=True)
    import_models: BoolProperty(name="2GIS models", default=True)
    import_map_points: BoolProperty(name="POI/parking markers", default=False)
    import_labels: BoolProperty(name="Labels text", default=False)
    import_point_candidates: BoolProperty(name="Unresolved point candidates", default=False)
    import_site_objects: BoolProperty(name="Site objects", default=False)
    building_height_scale: FloatProperty(name="Building height scale", default=1.0, min=0.1, max=10.0)
    large_model_scale_divisor: FloatProperty(name="Large GLB scale divisor", default=100.0, min=1.0, max=500.0)


class DGIS_OT_import_selected(Operator):
    bl_idname = "dgis.import_selected"
    bl_label = "Import map to scene"
    bl_description = "Import all enabled layers from the decoded MapGL folder into the current Blender scene"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        settings = scene_settings(context)
        if settings.open_console_before_import:
            open_system_console_if_possible()
        settings.last_import_log = str(default_import_log_path(Path(settings.decoded_dir).expanduser()))
        settings.last_import_stage = "Preparing import"
        try:
            decoded_dir, stats = import_decoded_scene(settings.decoded_dir, options_from_settings(settings))
        except Exception as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        self.report({"INFO"}, f"Imported 2GIS scene: {stats_text(stats)}")
        return {"FINISHED"}


class DGIS_OT_import_low_poly(Operator):
    bl_idname = "dgis.import_low_poly"
    bl_label = "Import Low Poly"
    bl_description = "Import only continuous ground and buildings for distant plans"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        settings = scene_settings(context)
        if settings.open_console_before_import:
            open_system_console_if_possible()
        settings.last_import_log = str(default_import_log_path(Path(settings.decoded_dir).expanduser()))
        settings.last_import_stage = "Preparing low poly import"
        options = {
            "clear_existing": settings.clear_existing,
            "tile_chunks": settings.tile_chunks,
            "log_file": settings.last_import_log,
            "ground": True,
            "ground_cut_water": False,
            "ground_cut_roads": True,
            "quarters": False,
            "raster": False,
            "roads": False,
            "bridges": False,
            "vehicle_bridges": False,
            "vehicle_underpasses": False,
            "pedestrian_grade": False,
            "paths": False,
            "tiles": False,
            "green": False,
            "forest": False,
            "water": False,
            "indoor": False,
            "buildings": True,
            "markings": False,
            "rail_routes": False,
            "models": False,
            "map_points": False,
            "labels": False,
            "point_candidates": False,
            "site_objects": False,
            "large_model_scale_divisor": settings.large_model_scale_divisor,
            "building_height_scale": settings.building_height_scale,
        }
        try:
            decoded_dir, stats = import_decoded_scene(settings.decoded_dir, options)
        except Exception as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        self.report({"INFO"}, f"Imported low poly scene: {stats_text(stats)}")
        return {"FINISHED"}


class DGIS_OT_fix_model_materials(Operator):
    bl_idname = "dgis.fix_model_materials"
    bl_label = "Fix Model Materials"
    bl_description = "Convert imported 2GIS model materials to opaque Principled BSDF so they cast and receive shadows"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        count = fix_existing_model_materials()
        self.report({"INFO"}, f"Fixed {count} model materials")
        return {"FINISHED"}


class DGIS_OT_import_layer(Operator):
    bl_idname = "dgis.import_layer"
    bl_label = "Import Layer"
    bl_description = "Import one 2GIS decoded layer"
    bl_options = {"REGISTER", "UNDO"}

    layer: EnumProperty(
        name="Layer",
        items=[
            ("raster", "Raster", "Raster reference tiles"),
            ("ground", "Ground", "Base ground rectangle"),
            ("quarters", "Quarters", "2GIS base quarter polygons"),
            ("roads", "Roads", "Road and parking fill"),
            ("vehicle_bridges", "Vehicle bridges", "Vehicle bridge and interchange bases"),
            ("vehicle_underpasses", "Underpasses", "Vehicle tunnel and underpass bases"),
            ("pedestrian_grade", "Ped over/under", "Pedestrian overpass and underpass bases"),
            ("paths", "Path fill", "Final walkway/path fill"),
            ("tiles", "Legacy ped areas", "Legacy pedestrian area polygons"),
            ("green", "Green", "Flat green polygons"),
            ("forest", "Forest", "Forest polygons"),
            ("water", "Water", "Water polygons"),
            ("indoor", "Indoor", "Indoor and floor-area overlays"),
            ("buildings", "Buildings", "Extruded building volumes"),
            ("markings", "Markings", "Road marking curves"),
            ("rail_routes", "Rail/routes", "Rail, bus, and tourist route lines"),
            ("models", "Models", "2GIS GLB model instances"),
            ("map_points", "Map points", "POI, parking, floor, and transport stop markers"),
            ("labels", "Labels", "House numbers and ALD labels as text"),
            ("point_candidates", "Point candidates", "Unresolved model candidates from 2GIS point layers"),
            ("site_objects", "Site objects", "Fences, kiosks, and similar small geometry"),
        ],
    )

    def execute(self, context):
        settings = scene_settings(context)
        if settings.open_console_before_import:
            open_system_console_if_possible()
        settings.last_import_log = str(default_import_log_path(Path(settings.decoded_dir).expanduser()))
        settings.last_import_stage = f"Preparing layer import: {self.layer}"
        options = {
            "clear_existing": False,
            "tile_chunks": settings.tile_chunks,
            "log_file": settings.last_import_log,
            "ground": False,
            "quarters": False,
            "raster": False,
            "roads": False,
            "bridges": False,
            "vehicle_bridges": False,
            "vehicle_underpasses": False,
            "pedestrian_grade": False,
            "paths": False,
            "tiles": False,
            "green": False,
            "forest": False,
            "water": False,
            "indoor": False,
            "buildings": False,
            "markings": False,
            "rail_routes": False,
            "models": False,
            "map_points": False,
            "labels": False,
            "point_candidates": False,
            "site_objects": False,
            "large_model_scale_divisor": settings.large_model_scale_divisor,
            "building_height_scale": settings.building_height_scale,
        }
        options[self.layer] = True
        try:
            decoded_dir, stats = import_decoded_scene(settings.decoded_dir, options)
        except Exception as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        count = stats.get(self.layer, stats.get("grade_separation", 0) if self.layer in {
            "vehicle_bridges",
            "vehicle_underpasses",
            "pedestrian_grade",
        } else 0)
        self.report({"INFO"}, f"Imported {self.layer}: {count}")
        return {"FINISHED"}


class DGIS_OT_clear_import(Operator):
    bl_idname = "dgis.clear_import"
    bl_label = "Clear 2GIS Import"
    bl_description = "Remove generated 2GIS import collections"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        count = clear_import_collections()
        self.report({"INFO"}, f"Removed {count} imported objects")
        return {"FINISHED"}


class DGIS_OT_open_import_log(Operator):
    bl_idname = "dgis.open_import_log"
    bl_label = "Open Import Log"
    bl_description = "Open the last 2GIS import log as a Blender text block"
    bl_options = {"REGISTER"}

    def execute(self, context):
        settings = scene_settings(context)
        path = Path(settings.last_import_log).expanduser() if settings.last_import_log else None
        if not path or not path.exists():
            self.report({"ERROR"}, f"Import log does not exist: {path}")
            return {"CANCELLED"}
        try:
            existing = bpy.data.texts.get(path.name)
            if existing:
                bpy.data.texts.remove(existing)
            bpy.data.texts.load(str(path))
        except Exception as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        self.report({"INFO"}, f"Opened import log: {path}")
        return {"FINISHED"}


class DGIS_OT_use_latest_export(Operator):
    bl_idname = "dgis.use_latest_export"
    bl_label = "Use Latest Export"
    bl_description = "Set decoded folder from decoded/latest.json"
    bl_options = {"REGISTER"}

    def execute(self, context):
        settings = scene_settings(context)
        decoded_dir = latest_decoded_dir().resolve()
        if not decoded_dir.exists():
            self.report({"ERROR"}, f"Latest decoded folder does not exist: {decoded_dir}")
            return {"CANCELLED"}
        settings.decoded_dir = str(decoded_dir)
        self.report({"INFO"}, f"Using {decoded_dir}")
        return {"FINISHED"}


class DGIS_PT_importer(Panel):
    bl_label = "Capture"
    bl_idname = "DGIS_PT_importer"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "2GIS"

    def draw(self, context):
        layout = self.layout
        settings = scene_settings(context)

        col = layout.column(align=True)
        col.label(text="MapGL decode → Blender")
        col.separator(factor=0.5)

        box = layout.box()
        box.label(text="Source", icon="FILE_FOLDER")
        box.prop(settings, "decoded_dir", text="")
        box.operator("dgis.use_latest_export", icon="FILE_REFRESH")

        layout.prop(settings, "clear_existing", text="Replace previous import")
        layout.prop(settings, "tile_chunks", text="Import as tile chunks")
        layout.prop(settings, "open_console_before_import", text="Open console before import")

        layout.separator()
        row = layout.row()
        row.scale_y = 1.25
        row.operator("dgis.import_selected", icon="IMPORT")

        row2 = layout.row(align=True)
        row2.operator("dgis.import_low_poly", icon="MOD_DECIM", text="Low poly")
        row2.operator("dgis.fix_model_materials", icon="MATERIAL", text="Fix materials")

        layout.operator("dgis.clear_import", icon="TRASH")

        log_box = layout.box()
        log_box.label(text="Diagnostics", icon="CONSOLE")
        log_box.prop(settings, "last_import_stage", text="Stage")
        log_box.prop(settings, "last_import_log", text="")
        log_box.operator("dgis.open_import_log", icon="TEXT")

        tune = layout.box()
        tune.label(text="Scale", icon="EMPTY_ARROWS")
        tune.prop(settings, "building_height_scale")
        tune.prop(settings, "large_model_scale_divisor")

        box = layout.box()
        box.label(text="Base", icon="WORLD")
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=False, align=True)
        grid.prop(settings, "import_raster")
        grid.prop(settings, "import_terrain")
        grid.prop(settings, "import_ground")
        grid.prop(settings, "import_quarters")
        grid.prop(settings, "import_water")

        box = layout.box()
        box.label(text="Transport", icon="MOD_LINEART")
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=False, align=True)
        grid.prop(settings, "import_roads")
        grid.prop(settings, "import_markings")
        grid.prop(settings, "import_rail_routes")
        grid.prop(settings, "import_bridges")
        sub = box.column(align=True)
        sub.enabled = settings.import_bridges
        sub.prop(settings, "import_vehicle_bridges")
        sub.prop(settings, "import_vehicle_underpasses")
        sub.prop(settings, "import_pedestrian_grade")

        box = layout.box()
        box.label(text="Surfaces", icon="MESH_PLANE")
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=False, align=True)
        grid.prop(settings, "import_paths")
        grid.prop(settings, "import_green")
        grid.prop(settings, "import_forest")
        grid.prop(settings, "import_indoor")
        grid.prop(settings, "import_tiles")

        box = layout.box()
        box.label(text="Objects", icon="OUTLINER_OB_MESH")
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=False, align=True)
        grid.prop(settings, "import_buildings")
        grid.prop(settings, "import_models")
        grid.prop(settings, "import_site_objects")
        grid.prop(settings, "import_map_points")

        box = layout.box()
        box.label(text="Debug / optional", icon="VIEWZOOM")
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=False, align=True)
        grid.prop(settings, "import_labels")
        grid.prop(settings, "import_point_candidates")

        box = layout.box()
        box.label(text="Import one")
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Raster")
        op.layer = "raster"
        op = row.operator("dgis.import_layer", text="Ground")
        op.layer = "ground"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Quarters")
        op.layer = "quarters"
        op = row.operator("dgis.import_layer", text="Roads")
        op.layer = "roads"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Veh bridges")
        op.layer = "vehicle_bridges"
        op = row.operator("dgis.import_layer", text="Underpasses")
        op.layer = "vehicle_underpasses"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Ped over/under")
        op.layer = "pedestrian_grade"
        op = row.operator("dgis.import_layer", text="Path fill")
        op.layer = "paths"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Legacy ped")
        op.layer = "tiles"
        op = row.operator("dgis.import_layer", text="Green")
        op.layer = "green"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Forest")
        op.layer = "forest"
        op = row.operator("dgis.import_layer", text="Water")
        op.layer = "water"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Indoor")
        op.layer = "indoor"
        op = row.operator("dgis.import_layer", text="Rail")
        op.layer = "rail_routes"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Buildings")
        op.layer = "buildings"
        op = row.operator("dgis.import_layer", text="Markings")
        op.layer = "markings"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Models")
        op.layer = "models"
        op = row.operator("dgis.import_layer", text="Points")
        op.layer = "map_points"
        row = box.row(align=True)
        op = row.operator("dgis.import_layer", text="Labels")
        op.layer = "labels"
        op = row.operator("dgis.import_layer", text="Candidates")
        op.layer = "point_candidates"
        op = row.operator("dgis.import_layer", text="Site")
        op.layer = "site_objects"


CLASSES = (
    DgisImporterSettings,
    DGIS_OT_import_selected,
    DGIS_OT_import_low_poly,
    DGIS_OT_fix_model_materials,
    DGIS_OT_import_layer,
    DGIS_OT_clear_import,
    DGIS_OT_open_import_log,
    DGIS_OT_use_latest_export,
    DGIS_PT_importer,
)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.dgis_importer_settings = PointerProperty(type=DgisImporterSettings)


def unregister():
    del bpy.types.Scene.dgis_importer_settings
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


def main():
    decoded_dir, stats = import_decoded_scene(decoded_dir_from_args(), {"clear_existing": False})
    print(f"Imported 2GIS decoded scene from: {decoded_dir}")
    print(stats_text(stats))


if __name__ == "__main__":
    if "--" in sys.argv or os.environ.get("BLENDER_2GIS_DECODED_DIR"):
        main()
    else:
        register()
