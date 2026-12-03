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

- Built-in reader (offline, free): text PDFs, Excel/CSV, emails, text. It reads by **layout**, not flat text:
  - **Positions.** It uses the position of every word on the page.
  - **Item tables.** Values are mapped to the column under each heading. Price conditions are never read as items: *Basic Price*, *State/Central GST*, *IGST*, *Schedule Qty/Date*, *Sub Total*.
  - **Label/value forms.** Buyer-portal layouts (Vend-X/Ariba style) are read as label/value grids, including values centred beside a multi-line label.
  - **Address boxes.** *Vendor*, *Bill to* and *Ship to* blocks are read separately.
  - **Boilerplate.** The general “Terms and conditions” pages are ignored.
- Every item is **validated**:
  - Grade is split from the name: “#Ph.Eur, BP & IP” → grade.
  - A unit is split from the quantity.
  - It checks qty × rate = amount, and repairs swapped or misplaced figures.
  - Anything doubtful is highlighted in the preview and in the editor before you save.
- Optional **AI reader** (Settings): scanned PDFs, photos and unusual layouts via the Claude API. The API key is kept
  only on that device. AI results go through the same validation.

## Printed Quotation and Sales Order

Fill in *Settings → Company profile* first: name, address, GSTIN, contact and the terms pages. If it is empty, it is filled from the *Vendor* box of the first PO you upload.

- **Quotation PDF**: buyer-portal layout.
  - Summarized details.
  - Quotation No., RFQ Ref. No., Date of RFQ, Validity, Delivery State, Destination and Price Basis.
  - Per item: HSN, Item Code, Required Quantity, Basic Price, GST Transition Type, GST %, Total Cost per unit and Payment Terms.
- **Sales Order PDF**: the customer's PO layout, mirrored.
  - Letterhead and Customer / Bill to / Ship to boxes.
  - Payment Terms, Inco Terms, Currency, Mode of Dispatch, SO No., Customer PO No., PO Date and RFQ No.
  - A conditions table: Basic Price, then CGST + SGST within the state or IGST between states (worked out from the GSTIN state codes).
  - Schedule, Sub Total, total amount in words (lakh/crore), and a terms page.
- Optional **AI reader** (Settings): scanned PDFs, photos and unusual layouts via the Claude API. The API key is kept
  only on that device.

## Development

Static site, no build step: `index.html`, `css/`, `js/` (`reconcile.js` engine, `layout.js` positional reader and
validation, `parse.js` extraction entry point, `extract.js` file readers, `print.js` quotation/SO layouts, `store.js`
storage/sync, `ai.js`, `app.js` UI). Vendored pdf.js and SheetJS in `vendor/`.

```bash
npm test
```

```bash
python3 -m http.server 8000
```

Pushes to `main` run the tests and deploy to GitHub Pages (`.github/workflows/deploy.yml`).
