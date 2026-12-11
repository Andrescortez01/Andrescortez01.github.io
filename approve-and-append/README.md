# Approve & Append — clickable demo with pilot signup

**Deploy to GitHub Pages:** create a GitHub repo and upload `index.html` (and this README) to its root. Go to **Settings → Pages**, set **Source: Deploy from a branch**, pick branch `main` and folder `/ (root)`, then save. After a minute the demo is live at `https://<user>.github.io/<repo>/`. It is one self-contained file, so it also works when opened directly from disk.

**Where pilot signups go:** open `index.html` and edit the commented `CONFIG` object at the top of the first `<script>` block:
- `SIGNUP_ENDPOINT: "https://formspree.io/f/xxxxxxx"` sends each signup to a Formspree form (create one at formspree.io and paste its endpoint). A Google Apps Script web app URL (`https://script.google.com/macros/s/.../exec`, deployed with access "Anyone") also works; the data arrives as form fields in `e.parameter`.
- `SIGNUP_EMAIL: "you@example.com"` (with no endpoint) shows a "Send by email" button after signup that opens the visitor's email app with the details prefilled.
- If both are empty, signups are only saved in the visitor's browser.

Every signup is also saved in that browser's `localStorage`. Open **Pilot signups (N)** in the page footer to see them, export a CSV, or clear them. "Reset demo data" does not touch signups. Signups are stored per browser and device, so export the CSV before clearing browser data.
