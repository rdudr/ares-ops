# ARES Console (AR Energy Services): standing rules

These hold for every session and every AR repository (ares-ops and the ares-* field apps, Grid Lens,
Report Studio).

## No inventory, ever
- AR has **no inventory app and no inventory link**. Never add one.
- When taking updates from KISEM, leave out KISEM's Inventory WTEA and anything that uses it:
  inventory tabs, inventory routes and files, "pick from the inventory" lists, inventory links in the
  Energy Ledger or reports, inventory icons or menu entries.
- Before committing a KISEM port, this must print nothing new:
  `git diff | grep -E '^\+' | grep -iE 'foxauditiitgn|iitgn|IIT Gandhinagar|KISEM|GridMap|FOX Console|kotak|inventory'`

## AR names and AR look
- KISEM logic (calculations, checks, security fixes) is taken; KISEM's names, people, addresses,
  logos, theme and layout are not. Always use AR's own names, AR's theme and AR's app links.
- Names: A-CMP = Air Findings, Thermo-X = Boiler & Fuel, GridMap = BRIEF, AC/AHU/Chiller = Cool Zone,
  Dryers = Dryer Heat, JET-Eff = Dye House, Lighting = Lux Survey, MLA = Motor Pulse,
  Pump EFF = Hydro Flow, Xmer-Eff = Trafo Check, AI-PQA = Grid Lens, FOX Console = ARES Console,
  PostMan = Report Studio.
- Never use the foxauditiitgn / KISEM theme.

## Bills
- The Energy Ledger reads scans and photos with PaddleOCR only; no Tesseract, and no bill goes to an
  AI service.

How KISEM updates are brought over: docs/kisem-sync/README.md and RUNBOOK.md.
