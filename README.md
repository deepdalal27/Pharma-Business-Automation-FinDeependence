# Pharma Order Desk · FinDeependence

**Live app:** https://deepdalal27.github.io/Pharma-Business-Automation-FinDeependence/

Stage-wise reconciliation for the pharma order cycle:

```
RFQ (customer) → Quotation (us) → Purchase Order (customer) → Sales Order (us)
          check 1              check 2                      check 3
```

Every check compares **item, strength, quality/grade (IP/BP/USP/EP…), quantity, unit, rate, amount, order value,
currency** and **terms**: payment, delivery, shipment/Incoterms, destination, freight, insurance, taxes/GST, packing,
shelf life, documents, warranty, other. A PO that arrives after the quotation's validity has expired is flagged too.
Differences are listed at the top of the deal in plain words.

## How to use

1. **Add documents** — drop a PDF, Excel/CSV, email (`.eml`, attachments included), text file or image, or paste text.
   The app works out whether it is an RFQ, quotation, PO or SO, reads the items and terms, and files it to the right
   deal (by reference number or customer name). You confirm, then it reconciles.
2. **New RFQ → Dashboard alert** for everyone ("New RFQ — prepare quotation"; desktop notification if allowed).
3. **Create quotation from RFQ** (items and terms copied, you fill in rates/terms) → *PDF* and *Email* buttons.
4. **PO received** → compared with the quotation; mismatches shown upfront.
5. **Create sales order from PO** → compared with the PO.
6. **Three-level checker sign-off** on each stage. Names come from the master list in *Settings* (editable).
   Level 2 can tick only after level 1, level 3 only after level 2. Mismatches need a remark. If a document is edited
   after a tick, that tick is marked out of date and must be redone. No logins — each person picks their name in the
   "I am…" box on their own device.

Reports: *Print report* (branded PDF) and *Excel* on every deal.

## Sharing with the three checkers

By default data stays in the browser. To give all three checkers one shared workspace:

1. Create a **fine-grained GitHub token** for this repository only, with **Contents: Read and write**.
2. In *Settings → Team sharing*, paste the token, choose a team passphrase, press **Connect & sync**.
3. Press **Copy team invite link** and send it privately to the checkers. Opening it sets up their device.

The workspace is stored on the `workspace-data` branch as `workspace.enc.json`, **AES-256-GCM encrypted** with the
passphrase, so the public repo only holds ciphertext. Devices sync every ~45 seconds and on every change.

## Reading documents

- Built-in reader (offline, free): text PDFs, Excel/CSV, emails, text. Every extracted figure is editable before saving.
- Optional **AI reader** (Settings): scanned PDFs, photos and unusual layouts via the Claude API. The API key is kept
  only on that device.

## Development

Static site, no build step: `index.html`, `css/`, `js/` (`reconcile.js` engine, `parse.js` extraction, `extract.js`
file readers, `store.js` storage/sync, `ai.js`, `app.js` UI). Vendored pdf.js and SheetJS in `vendor/`.

```bash
npm test
```

```bash
python3 -m http.server 8000
```

Pushes to `main` run the tests and deploy to GitHub Pages (`.github/workflows/deploy.yml`).
