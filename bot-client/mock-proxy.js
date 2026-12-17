import http from "node:http";
import net from "node:net";

const PORTS = [8888, 8889];
const EXPECTED_USER = "demo";
const EXPECTED_PASS = "demo123";

function isAuthorized(req) {
  const header = req.headers["proxy-authorization"];
  if (!header || !header.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf-8");
  const idx = decoded.indexOf(":");
  if (idx === -1) return false;
  const user = decoded.slice(0, idx);
  const pass = decoded.slice(idx + 1);
  return user === EXPECTED_USER && pass === EXPECTED_PASS;
}

function sendProxyAuthRequired(res) {
  res.writeHead(407, {
    "Proxy-Authenticate": 'Basic realm="Local Demo Proxy"',
    "Content-Type": "text/plain",
  });
  res.end("Proxy Authentication Required");
}

function startMockProxy(port) {
  const server = http.createServer((clientReq, clientRes) => {
    if (!isAuthorized(clientReq)) {
      console.log(`[PROXY :${port}] 407 Auth required -> ${clientReq.method} ${clientReq.url}`);
      return sendProxyAuthRequired(clientRes);
    }

    let targetUrl;
    try {
      targetUrl = new URL(clientReq.url);
    } catch {
      clientRes.writeHead(400);
      return clientRes.end("Invalid proxy request URL");
    }

    console.log(`[PROXY :${port}] ${clientReq.method} ${targetUrl.href}`);

    const headers = { ...clientReq.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];

    const upstreamReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 80,
        path: targetUrl.pathname + targetUrl.search,
        method: clientReq.method,
        headers,
      },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(clientRes);
      }
    );

    upstreamReq.on("error", (err) => {
      console.error(`[PROXY :${port}] Upstream error: ${err.message}`);
      if (!clientRes.headersSent) clientRes.writeHead(502);
      clientRes.end(`Proxy upstream error: ${err.message}`);
    });

    clientReq.pipe(upstreamReq);
  });

  server.on("connect", (req, clientSocket, head) => {
    if (!isAuthorized(req)) {
      clientSocket.write(
        "HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Local Demo Proxy\"\r\n\r\n"
      );
      clientSocket.destroy();
      return;
    }

    const [host, portStr] = req.url.split(":");
    const targetPort = Number(portStr) || 443;
    console.log(`[PROXY :${port}] CONNECT ${host}:${targetPort}`);

    const serverSocket = net.connect(targetPort, host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) serverSocket.write(head);
      serverSocket.pipe(clientSocket);
      clientSocket.pipe(serverSocket);
    });

    serverSocket.on("error", (err) => {
      console.error(`[PROXY :${port}] Tunnel error: ${err.message}`);
      clientSocket.destroy();
    });
    clientSocket.on("error", () => serverSocket.destroy());
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(
      `Demo Proxy running on 127.0.0.1:${port} (entry: 127.0.0.1:${port}:${EXPECTED_USER}:${EXPECTED_PASS})`
    );
  });

  return server;
}

PORTS.forEach(startMockProxy);
