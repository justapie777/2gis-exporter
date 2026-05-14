const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const root = __dirname;
const port = Number(process.env.PORT || 8765);
const decodedRoot = path.join(root, "decoded");

const types = {
  ".html": "text/html;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".geojson": "application/geo+json;charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".md": "text/markdown;charset=utf-8",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function decodedUrl(decodedDir) {
  return `./${path.relative(root, decodedDir).replace(/\\/g, "/")}`;
}

function writeLatestDecoded(decodedDir, sourceCapture) {
  fs.mkdirSync(decodedRoot, { recursive: true });
  fs.writeFileSync(
    path.join(decodedRoot, "latest.json"),
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        decodedDir,
        url: decodedUrl(decodedDir),
        sourceCapture,
      },
      null,
      2,
    ),
  );
}

function runNode(script, args, callback) {
  const existingNodeOptions = process.env.NODE_OPTIONS || "";
  const heapFlag = "--max-old-space-size=8192";
  const nodeOptions = existingNodeOptions.includes("--max-old-space-size")
    ? existingNodeOptions
    : `${existingNodeOptions} ${heapFlag}`.trim();
  execFile(
    process.execPath,
    [path.join(root, script), ...args],
    { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: nodeOptions } },
    callback,
  );
}

function decodeCapture(filePath, callback) {
  runNode("decode-captures.js", [filePath], (decodeError, stdout, stderr) => {
    if (decodeError) {
      callback(new Error(`${decodeError.message}\n${stderr || stdout || ""}`));
      return;
    }

    const captureName = path.basename(filePath, ".json");
    const decodedDir = path.join(decodedRoot, captureName);
    runNode("decode-rofl-streams.js", [decodedDir], (roflError, roflStdout, roflStderr) => {
      if (roflError) {
        callback(new Error(`${roflError.message}\n${roflStderr || roflStdout || ""}`));
        return;
      }
      runNode("extract-traffic-lanes.js", [decodedDir], (laneError, laneStdout, laneStderr) => {
        if (laneError) {
          callback(new Error(`${laneError.message}\n${laneStderr || laneStdout || ""}`));
          return;
        }
        runNode("extract-2gis-model-assets.js", [decodedDir], (modelError, modelStdout, modelStderr) => {
        if (modelError) {
          callback(new Error(`${modelError.message}\n${modelStderr || modelStdout || ""}`));
          return;
        }
        const finish = (rasterStdout = "") => {
          writeLatestDecoded(decodedDir, filePath);
          callback(null, {
            decodedDir,
            url: decodedUrl(decodedDir),
            models: (modelStdout || "").trim(),
            rasterUnderlay: rasterStdout.trim(),
          });
        };
        if (!fs.existsSync(path.join(root, "capture-raster-underlay.js"))) {
          finish();
          return;
        }
        runNode("capture-raster-underlay.js", [decodedDir], (rasterError, rasterStdout, rasterStderr) => {
          if (rasterError) {
            console.warn(`${rasterError.message}\n${rasterStderr || rasterStdout || ""}`);
          }
          finish(rasterStdout || "");
        });
      });
      });
    });
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${port}`);

  if (req.method === "POST" && url.pathname === "/save-captures") {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let parsed;
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch {
        send(res, 400, JSON.stringify({ error: "Invalid JSON" }), {
          "content-type": "application/json;charset=utf-8",
        });
        return;
      }

      const dir = path.join(root, "captures");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filePath = path.join(dir, `mapgl-captures-${stamp}.json`);
      fs.mkdir(dir, { recursive: true }, (mkdirError) => {
        if (mkdirError) {
          send(res, 500, JSON.stringify({ error: mkdirError.message }), {
            "content-type": "application/json;charset=utf-8",
          });
          return;
        }

        fs.writeFile(filePath, JSON.stringify(parsed, null, 2), (writeError) => {
          if (writeError) {
            send(res, 500, JSON.stringify({ error: writeError.message }), {
              "content-type": "application/json;charset=utf-8",
            });
            return;
          }

          decodeCapture(filePath, (decodeError, decoded) => {
            if (decodeError) {
              send(
                res,
                500,
                JSON.stringify({
                  ok: false,
                  file: filePath,
                  error: decodeError.message,
                }),
                {
                  "content-type": "application/json;charset=utf-8",
                },
              );
              return;
            }

            send(res, 200, JSON.stringify({ ok: true, file: filePath, decoded }), {
              "content-type": "application/json;charset=utf-8",
            });
          });
        });
      });
    });
    return;
  }

  const relativePath = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const filePath = path.resolve(root, relativePath);

  if (!filePath.startsWith(root)) {
    send(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      send(res, 404, "Not found");
      return;
    }

    send(res, 200, data, {
      "content-type": types[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
    });
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`MapGL capture server: http://127.0.0.1:${port}`);
});
