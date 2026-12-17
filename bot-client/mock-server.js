import http from "node:http";

const PORT = 3000;
let slotOpen = false;
let simulate429 = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/admin/open") {
    slotOpen = true;
    simulate429 = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock slots are now OPEN! Reload or wait for bot to detect.");
  }

  if (url.pathname === "/admin/close") {
    slotOpen = false;
    simulate429 = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock slots are now CLOSED.");
  }

  if (url.pathname === "/admin/429") {
    simulate429 = true;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock server is now simulating HTTP 429 Too Many Requests.");
  }

  if (url.pathname === "/booking-options") {
    const sessionId = url.searchParams.get("session") || "MOCK-SESSION-01";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`
      <!doctype html>
      <html>
        <head><title>Booking Options — Mock BD Portal</title></head>
        <body style="font-family: sans-serif; max-width: 680px; margin: 40px auto;">
          <h1 style="color: #0a7d32;">Slot Reserved! (Handover Successful)</h1>
          <p><strong>Session ID:</strong> ${sessionId}</p>
          <p>এখন ইউজার নিজে ফর্ম ফিল-আপ করে পেমেন্ট কমপ্লিট করবে।</p>
          <form>
            <label>Full Name: <input type="text" placeholder="Your Name" /></label><br/><br/>
            <label>Passport / NID: <input type="text" placeholder="ID Number" /></label><br/><br/>
            <button type="button" onclick="alert('Demo Booking Submitted!')">Confirm Booking</button>
          </form>
        </body>
      </html>
    `);
  }

  // Main monitored page
  if (simulate429) {
    res.writeHead(429, { "Content-Type": "text/plain" });
    return res.end("HTTP 429 — Too Many Requests (Simulated)");
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  const sessionToken = Math.random().toString(36).slice(2, 10).toUpperCase();

  return res.end(`
    <!doctype html>
    <html>
      <head><title>Mock BD Appointment Portal</title></head>
      <body style="font-family: sans-serif; max-width: 720px; margin: 40px auto;">
        <h1>Mock BD Booking Portal (Local Test)</h1>
        <p>Controls:
          <a href="/admin/open" target="_blank">Open Slots</a> |
          <a href="/admin/close" target="_blank">Close Slots</a> |
          <a href="/admin/429" target="_blank">Simulate 429</a>
        </p>
        <hr />
        <div class="slot" style="padding: 16px; border: 1px solid #ccc; margin-bottom: 12px;">
          <h3>Dhaka Center — 25 Dec 2026</h3>
          ${
            slotOpen
              ? `<a href="/booking-options?session=${sessionToken}"><button style="background:#16a34a;color:#fff;padding:10px 18px;border:none;cursor:pointer;">Book Now</button></a>`
              : `<span style="color:#b91c1c;">No seats available yet (Booking opens soon)</span>`
          }
        </div>
      </body>
    </html>
  `);
});

server.listen(PORT, () => {
  console.log(`Mock BD Portal running at http://localhost:${PORT}`);
  console.log(`  -> Open slots   : http://localhost:${PORT}/admin/open`);
  console.log(`  -> Close slots  : http://localhost:${PORT}/admin/close`);
  console.log(`  -> Simulate 429 : http://localhost:${PORT}/admin/429`);
});
