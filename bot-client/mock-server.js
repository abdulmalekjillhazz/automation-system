import http from "node:http";

const PORT = 3000;
let slotOpen = false;
let simulate429 = false;
let simulateForbidden = false;
let simulateWicket = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === "/admin/open") {
    slotOpen = true;
    simulate429 = false;
    simulateForbidden = false;
    simulateWicket = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock slots are now OPEN!");
  }

  if (url.pathname === "/admin/close") {
    slotOpen = false;
    simulate429 = false;
    simulateForbidden = false;
    simulateWicket = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock slots are now CLOSED.");
  }

  if (url.pathname === "/admin/429") {
    simulate429 = true;
    simulateForbidden = false;
    simulateWicket = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock server is now simulating HTTP 429 Too Many Requests.");
  }

  if (url.pathname === "/admin/forbidden") {
    simulateForbidden = true;
    simulate429 = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock server is now simulating Goethe Forbidden (403) on entry.");
  }

  if (url.pathname === "/admin/wicket") {
    simulateWicket = true;
    simulateForbidden = false;
    simulate429 = false;
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("Mock server is now simulating Goethe concurrent booking conflict.");
  }

  if (url.pathname === "/coe/entry") {
    if (simulateForbidden) {
      res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<html><head><title>Forbidden</title></head><body><h1>Forbidden</h1><p>Your request was forbidden by the server.</p></body></html>");
    }
    if (simulateWicket) {
      res.writeHead(302, { Location: "/coe/wicket/page?3" });
      return res.end();
    }
    const sid = url.searchParams.get("session") || "MOCK-SESSION-01";
    res.writeHead(302, { Location: `/coe/options?coessionid=${sid}` });
    return res.end();
  }

  if (url.pathname === "/coe/wicket/page") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`
      <!doctype html>
      <html>
        <head><title>Fehler</title></head>
        <body style="font-family: sans-serif; max-width: 680px; margin: 40px auto;">
          <h1>BUCHUNG</h1>
          <p style="color:#b91c1c;">Bitte beenden Sie andere begonnene Buchungen bevor Sie eine neue Buchung starten.</p>
          <a href="/">ZUR GOETHE.DE STARTSEITE</a>
        </body>
      </html>
    `);
  }

  if (url.pathname === "/coe/options") {
    const sid = url.searchParams.get("coessionid") || "MOCK-SESSION-01";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`
      <!doctype html>
      <html>
        <head><title>Optionen — Mock Portal</title></head>
        <body style="font-family: sans-serif; max-width: 720px; margin: 40px auto;">
          <h1>BUCHUNG — AUSWAHL</h1>
          <p><strong>Session ID:</strong> ${sid}</p>
          <h3>VERFÜGBARE MODULE: BITTE AUSWÄHLEN</h3>
          <form action="/coe/personal-details" method="GET">
            <input type="hidden" name="coessionid" value="${sid}" />
            <ul style="list-style:none; padding:0;">
              <li><label><input type="checkbox" name="mod" value="LESEN" /> LESEN — 25.11.2026 08:30-09:35</label></li>
              <li><label><input type="checkbox" name="mod" value="HÖREN" /> HÖREN — 25.11.2026 09:45-10:25</label></li>
              <li><label><input type="checkbox" name="mod" value="SCHREIBEN" /> SCHREIBEN — 25.11.2026 10:30-11:45</label></li>
              <li><label><input type="checkbox" name="mod" value="SPRECHEN" /> SPRECHEN — 25.11.2026 12:30-18:00</label></li>
            </ul>
            <p><strong>GESAMTPREIS DER AUSWAHL 12.400,00 THB</strong></p>
            <button type="submit" style="background:#0284c7;color:#fff;padding:10px 18px;border:none;cursor:pointer;">WEITER &gt;&gt;</button>
          </form>
        </body>
      </html>
    `);
  }

  if (url.pathname === "/coe/personal-details") {
    const mods = url.searchParams.getAll("mod");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`
      <!doctype html>
      <html>
        <head><title>Persönliche Angaben — Mock Portal</title></head>
        <body style="font-family: sans-serif; max-width: 680px; margin: 40px auto;">
          <h1 style="color: #0a7d32;">Module Selection Confirmed! (Handover Ready)</h1>
          <p><strong>Selected Modules:</strong> ${mods.join(", ") || "None"}</p>
          <p>Complete personal details and payment manually in this browser window.</p>
          <form>
            <label>Full Name: <input type="text" placeholder="Your Name" /></label><br/><br/>
            <label>Passport / ID: <input type="text" placeholder="ID Number" /></label><br/><br/>
            <button type="button" onclick="alert('Demo Booking Submitted!')">Confirm Booking</button>
          </form>
        </body>
      </html>
    `);
  }

  if (simulate429) {
    res.writeHead(429, { "Content-Type": "text/plain" });
    return res.end("HTTP 429 — Too Many Requests (Simulated)");
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  const sessionToken = Math.random().toString(36).slice(2, 10).toUpperCase();

  return res.end(`
    <!doctype html>
    <html>
      <head><title>Goethe-Zertifikat B2 — Mock Portal</title></head>
      <body style="font-family: sans-serif; max-width: 820px; margin: 40px auto;">
        <h1>Mock Exam Booking Portal (Local Test)</h1>
        <p>Controls:
          <a href="/admin/open" target="_blank">Open Slots</a> |
          <a href="/admin/close" target="_blank">Close Slots</a> |
          <a href="/admin/429" target="_blank">Simulate 429</a> |
          <a href="/admin/forbidden" target="_blank">Simulate Forbidden</a> |
          <a href="/admin/wicket" target="_blank">Simulate Wicket Conflict</a>
        </p>
        <hr />
        <table border="1" cellpadding="10" cellspacing="0" width="100%">
          <thead>
            <tr>
              <th>TERMIN &amp; ORT</th>
              <th>ONLINE-ANMELDEFRIST</th>
              <th>PREIS</th>
              <th>AKTION</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>25.11.2026<br/>Bangkok<br/>Durchführung auf Papier</td>
              <td>12.10.2026 - 14.11.2026</td>
              <td>12.400,00 THB</td>
              <td>
                ${
                  slotOpen
                    ? `<a href="/coe/entry?session=${sessionToken}"><button style="background:#84bd00;color:#111;padding:10px 18px;border:none;font-weight:bold;cursor:pointer;">&gt; MODULE WÄHLEN</button></a>`
                    : `<span style="color:#b91c1c;">Ausgebucht (No seats available)</span>`
                }
              </td>
            </tr>
            <tr>
              <td>07.12.2026<br/>Bangkok<br/>Durchführung am Laptop</td>
              <td>04.11.2026 - 27.11.2026</td>
              <td>12.400,00 THB</td>
              <td>
                ${
                  slotOpen
                    ? `<a href="/coe/entry?session=${sessionToken}2"><button style="background:#84bd00;color:#111;padding:10px 18px;border:none;font-weight:bold;cursor:pointer;">&gt; MODULE WÄHLEN</button></a>`
                    : `<span style="color:#b91c1c;">Ausgebucht (No seats available)</span>`
                }
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `);
});

server.listen(PORT, () => {
  console.log(`Mock Portal running at http://localhost:${PORT}`);
  console.log(`  -> Open slots        : http://localhost:${PORT}/admin/open`);
  console.log(`  -> Close slots       : http://localhost:${PORT}/admin/close`);
  console.log(`  -> Simulate 429      : http://localhost:${PORT}/admin/429`);
  console.log(`  -> Simulate 403      : http://localhost:${PORT}/admin/forbidden`);
  console.log(`  -> Simulate Wicket   : http://localhost:${PORT}/admin/wicket`);
});
