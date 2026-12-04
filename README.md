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

## Outstanding receivables and payment reminders

The **Outstanding** tab shows how much is due to you, from whom and for how long:

- Totals: outstanding, overdue, falling due in 7 days, and the number of parties with dues.
- Ageing: not yet due, 1–30, 31–60, 61–90 and over 90 days.
- A party-wise table. Click a party to see its invoices, record payments (part or full), write off a balance, and keep its email and CC addresses.

**Ways to add invoices:**

- **Add to outstanding** on a Sales Order. The amount (with GST) and the credit days come from the SO's payment terms.
- **+ Add invoice**, by hand.
- **Import Excel / CSV**, for example Tally's *Bills Receivable* report. Re-importing updates balances. Tick *complete list* to mark invoices missing from the file as paid.

**Payment reminders.** The tone follows how late the payment is: courtesy, gentle, firm, then final. The invoices are listed in a table, and the message can be edited before sending. The reminder date is logged for each party. *Remind all overdue* sends one email to each overdue party.

### Sending email — free

- **Without setup:** a reminder opens ready-written in Gmail, Yahoo Mail or your mail app, and you press Send.
- **Direct sending from the app:** set it up once in *Settings → Email sending*. It uses a small Google Apps Script that runs inside your own Gmail account. There is no paid service and no server.
  1. Sign in to the Gmail account you send from and open https://script.google.com → **New project**.
  2. In the app, press **Copy script code**. Paste it over the editor contents and save.
  3. **Deploy → New deployment → Web app**. Set *Execute as: Me* and *Who has access: Anyone*. Authorise when asked, then copy the web app URL.
  4. Paste the URL into the app and press **Connect & test**. The sending addresses found in that Gmail are listed.
  5. **To send from a Yahoo (or other) address as well:**
     - In Gmail, go to *Settings → Accounts → Send mail as → Add another email address*.
     - Use SMTP server `smtp.mail.yahoo.com`, port 465 (SSL), and a Yahoo **app password** (Yahoo → Account security → Generate app password).
     - Press **Connect & test** again, and the Yahoo address appears in the *From* list.

Gmail allows about 100 such emails a day on a free account. The secret key in the script stops anyone else from using your web app URL. The URL and key stay on your device, or in the encrypted team workspace. They are never in the repository.

## Reading RFQs and POs from email (free)

The app reads new emails in your Gmail and Yahoo mailboxes. It files the RFQs and purchase orders it finds into the right deal, exactly as if you had uploaded them.

- **Which emails are read:** those that look like an RFQ, enquiry, quotation or purchase order, or that carry a PDF, Excel or CSV file. Attachments and the email body are both read.
- **What happens next:**
  - A recognised **RFQ or PO with items** is filed automatically. The Dashboard shows "New RFQ by email" or "New PO by email".
  - Anything unclear waits in **Add documents → From your email** for you to *Check & file* or *Skip*. That covers a quotation, an unknown type, no items read, or a deal that already holds a different PO.
- **How often:** checks run every 5 minutes while the app is open, or when you press *Check mail now*.
- **Your mailbox is untouched:** emails are never deleted or marked as read. Gmail threads that were handed over get the label *Order Desk*.

**Gmail.** This uses the same Google Apps Script as email sending, version 2 or later.

1. Press *Copy script code* in *Settings → Email sending*. Paste it over the old code and save.
2. Go to **Deploy → Manage deployments → ✎ Edit → Version: New version → Deploy**. The URL stays the same.
3. Press *Connect & test*.

**Yahoo.** Yahoo no longer forwards mail on free accounts, and Gmail has stopped fetching mail from other mailboxes. So the workflow `.github/workflows/mail-inbox.yml` reads the Yahoo inbox over IMAP every 15 minutes. It is free on a public repository.

1. Connect *Team sharing* in the app first.
2. In Yahoo, generate an **app password**: Account info → Account security → Generate app password.
3. Add three repository secrets under **Settings → Secrets and variables → Actions**:
   - `INBOX_EMAIL`: the Yahoo address
   - `INBOX_APP_PASSWORD`: the app password
   - `WORKSPACE_PASSPHRASE`: the team passphrase
4. Under **Actions → Read mail inbox (Yahoo) → Run workflow**, run it once to test.

**How the Yahoo emails reach the app:**

- The workflow saves new relevant emails as `inbox/*.enc.json` on the `workspace-data` branch. They are encrypted with the team passphrase.
- The app picks them up, files them, and then deletes the files.
- The address and password live only in GitHub secrets.
- Any other IMAP mailbox works too. Set `INBOX_IMAP_HOST` if the server can't be worked out from the address.

GitHub pauses scheduled workflows in a repository that has had no activity for 60 days. If that happens, re-enable the workflow in the *Actions* tab. *Run the Yahoo reader now* in Settings starts it on demand, but only if the team token also has **Actions: Read and write**.

## Development

Static site, no build step: `index.html`, `css/`, `js/` (`reconcile.js` engine, `layout.js` positional reader and
validation, `parse.js` extraction entry point, `extract.js` file readers, `print.js` quotation/SO layouts, `outstanding.js` receivables and reminder wording, `mailer.js` Apps Script sender and Gmail reader, `inbox.js` email filtering rules, `cryptobox.js` shared encryption, `tools/mail-fetch.mjs` IMAP reader for the GitHub Action, `store.js`
storage/sync, `ai.js`, `app.js` UI). Vendored pdf.js and SheetJS in `vendor/`.

```bash
npm test
```

```bash
python3 -m http.server 8000
```

Pushes to `main` run the tests and deploy to GitHub Pages (`.github/workflows/deploy.yml`).
