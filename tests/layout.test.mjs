// Layout-aware reading: synthetic pages that mimic a pharma customer's ERP purchase order and a buyer-portal
// quotation (fake companies and numbers), plus the repair rules and the new print helpers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLines, extractGrade, validateDoc } from "../js/layout.js";
import { smartParse } from "../js/parse.js";
import { reconcileStage, STAGES, termCompare, refMatch, samePartyName } from "../js/reconcile.js";
import { amountInWords, lineCalc, gstMode, salesOrderHtml, quotationHtml } from "../js/print.js";

// rows: [y, h, [x, text], [x, text] …] in top-down page coordinates → pdf.js-like page
function page(rows, height = 842) {
  const items = [];
  for (const [y, h, ...segs] of rows) for (const [x, s] of segs) items.push({ x, y: height - y, w: s.length * h * 0.48, h, s });
  return { height, items };
}

const PO_PAGES = [
  page([
    [28, 12, [200, "Acme Lifesciences Limited"]],
    [40, 8, [60, "Plot 12, MIDC Industrial Area, Pune 411019 MAHARASHTRA Tel: +91-20-5550000"]],
    [80, 12, [9, "Vendor : 500123"], [215, "Bill to"], [425, "Ship To"]],
    [92, 8, [9, "SAMPLE TRADERS"], [215, "ACME LIFESCIENCES LTD., UNIT II,"], [425, "ACME LIFESCIENCES LTD., UNIT II,"]],
    [104, 8, [9, "12, MARKET ROAD"], [215, "PLOT 12, MIDC"], [425, "PLOT 12, MIDC"]],
    [116, 8, [9, "AHMEDABAD 380001 Gujarat"], [215, "PUNE 411019"], [425, "PUNE 411019"]],
    [128, 8, [9, "GST"], [56, ": 24ABCDE1234F1Z5"], [215, "GST No. 27AAACA1111B1Z2"], [425, "GST No. 27AAACA1111B1Z2"]],
    [150, 12, [9, "Payment Terms: 45 days from date of invoice"], [425, "PO Number: 4500098765"]],
    [162, 10, [9, "Inco Terms: Delivered At Place"], [425, "PO Date: 10-DEC-2026"]],
    [174, 10, [9, "Currency: INR"], [425, "RFQ No: RFQ-27-0101"]],
    [186, 10, [9, "Mode of Dispatch : BY ROAD"]],
    [203, 10, [9, "Remarks :"], [71, "unit II stores"]],
    [260, 10, [20, "No."], [129, "Details"], [243, "UOM"], [283, "QTY"], [394, "Conditions"], [527, "Rate/Unit"], [584, "Amount"]],
    [272, 10, [590, "(INR)"]],
    [286, 9, [9, "10"], [51, "Material Code : 40512"], [245, "KG"], [273, "2,500.00"], [318, "Basic Price"], [413, "210.00 INR"], [526, "1 KG"], [576, "525,000.00"]],
    [298, 9, [51, "Lactose Monohydrate #Ph.Eur, BP & USP"], [318, "IGST"], [413, "18.00"], [588, "94,500.00"]],
    [310, 8, [61, "HSN : 17021100"]],
    [322, 8, [61, "Spec no: SP-LAC-7"]],
    [334, 8, [59, "Remaining Shelf Life : Minimum 75% shelf life"]],
    [346, 8, [51, "at the time of receipt."]],
    [358, 9, [61, "DMF No :"], [318, "Schedule Qty."], [411, "Schedule Date"], [524, "Sub Total"]],
    [370, 8, [318, "2,500.000"], [411, "15-JAN-2027"], [580, "619,500.00"]],
    [380, 9, [9, "20"], [51, "Material Code : 40977"], [245, "KG"], [273, "100.00"], [318, "Basic Price"], [413, "1,250.00 INR"], [526, "1 KG"], [576, "125,000.00"]],
    [392, 9, [51, "Croscarmellose Sodium USP"], [318, "IGST"], [413, "18.00"], [588, "22,500.00"]],
    [404, 8, [61, "HSN : 39123100"]],
    [416, 9, [318, "Schedule Qty."], [411, "Schedule Date"], [524, "Sub Total"]],
    [428, 8, [318, "100.000"], [411, "15-JAN-2027"], [580, "147,500.00"]],
    [454, 9, [9, "Total Amount (in words) : INR SEVEN LAKH SIXTY SEVEN THOUSAND Only"], [524, "Total Value : 767,000.00"]],
  ]),
  page([
    [33, 14, [243, "Terms and conditions :"]],
    [45, 11, [11, "Delivery - time is the essence of this contract and late supplies may be rejected at supplier cost."]],
    [69, 11, [11, "Payment : will be released only after QC approval of the material."]],
  ]),
];

const QUOTE_PAGES = [
  page([
    [54, 12, [46, "Quotation for RFQ(PUR/Asha/RFQ-27-0101) sent to ACME_RM of Lactose Monohydrate Ph.Eur, BP"]],
    [67, 12, [46, "& USP"]],
    [95, 9.3, [46, "From:"], [75, "Asha (noreply@portal.example)"]],
    [270, 9.3, [48, "M/s SAMPLE TRADERS"]],
    [742, 9.3, [55, "Company:ACME_RM"]],
  ]),
  page([
    [66, 9.3, [52, "Quotation No."], [211, "117"]],
    [80, 9.3, [52, "RFQ Ref. No."], [211, "PUR/Asha/RFQ-27-0101"]],
    [94, 9.3, [52, "Date"], [211, "08/12/26 IST"]],
    [108, 9.3, [52, "Date of RFQ"], [211, "05/12/26 IST"]],
    [123, 9.3, [52, "Validity"], [211, "20/12/26"], [261, "IST"]],
    [194, 9.3, [56, "Delivery State"], [211, "27-Maharashtra"]],
    [222, 9.3, [56, "Price Basis"], [112, "*"], [211, "Delivered At Place-DAP"]],
    [251, 9.3, [56, "Item"], [84, "*"]],
    [284, 9.3, [52, "Lactose Monohydrate Ph.Eu"]],
    [298, 9.3, [52, "r, BP & USP"]],
    [328, 9.3, [56, "HSN/SAC Code"], [132, "*"], [211, "17021100"]],
    [342, 9.3, [56, "Item Code"], [211, "40512"]],
    [399, 9.3, [56, "Required Delivery Schedule"], [211, "15/01/2027,2500,0099(00010)"]],
    [482, 9.3, [56, "Required Quantity"], [146, "*"], [211, "2500 KG"]],
    [496, 9.3, [56, "Basic Price"], [112, "*"], [128, "₹"], [211, "210"], [247, "per"], [269, "KG"]],
    [524, 9.3, [56, "GST Transition Type"], [154, "*"], [167, "(Select"]],
    [536, 9.3, [56, "IntraState when your dispatch"]],
    [559, 9.3, [56, "state. Select InterState when"], [211, "Outside State (Inter State)"]],
    [581, 9.3, [56, "than destination of delivery"]],
    [607, 9.3, [56, "GST %"], [95, "*"], [211, "18"]],
    [693, 9.3, [211, "45 days from date of"]],
    [698, 9.3, [56, "Payment Terms"], [134, "*"]],
    [704, 9.3, [211, "invoice-PT45"]],
    [718, 9.3, [56, "Packing Instruction"]],
    [779, 9.3, [54, "Vendor: SAMPLE TRADERS"], [212, "Address:"]],
    [790, 9.3, [54, "Vendor Code: 500123"]],
  ]),
];

const po = () => smartParse({ lines: buildLines(PO_PAGES) });
const quote = () => smartParse({ lines: buildLines(QUOTE_PAGES) });

test("ERP purchase order: header boxes, conditions table and terms page", () => {
  const d = po();
  assert.equal(d.kind, "po");
  assert.equal(d.docNo, "4500098765");
  assert.equal(d.date, "10-DEC-2026");
  assert.equal(d.rfqRef, "RFQ-27-0101");
  assert.equal(d.party, "Acme Lifesciences Limited");
  assert.equal(d.currency, "INR");
  assert.equal(d.vendorCode, "500123");
  assert.equal(d.vendor.name, "SAMPLE TRADERS");
  assert.equal(d.vendor.gstin, "24ABCDE1234F1Z5");
  assert.equal(d.partyGstin, "27AAACA1111B1Z2");
  assert.equal(d.terms.payment, "45 days from date of invoice");
  assert.equal(d.terms.shipment, "Delivered At Place");
  assert.equal(d.terms.dispatch, "BY ROAD");
  // the general T&C page must not leak into the order's terms
  assert.ok(!/essence/.test(d.terms.delivery || ""));
  assert.ok(!/QC approval/.test(d.terms.payment));
  assert.equal(d.items.length, 2, JSON.stringify(d.items.map((i) => i.name)));
  const [a, b] = d.items;
  assert.deepEqual([a.name, a.spec, a.code, a.hsn, a.qty, a.unit, a.rate, a.amount, a.gst, a.schedule, a.specNo],
    ["Lactose Monohydrate", "Ph.Eur, BP & USP", "40512", "17021100", 2500, "KG", 210, 525000, 18, "15-JAN-2027", "SP-LAC-7"]);
  assert.match(a.shelfLife, /Minimum 75% shelf life at the time of receipt/);
  assert.deepEqual([b.name, b.spec, b.qty, b.rate, b.amount, b.gst], ["Croscarmellose Sodium", "USP", 100, 1250, 125000, 18]);
  assert.equal(d.items.every((i) => !i.flags.length), true);
  assert.equal(d.totals.grand, 767000);
  assert.deepEqual(d.flags, []);
  assert.match(d.terms.taxes, /GST 18%.*IGST/);
});

test("portal quotation: label/value grid, wrapped item name, centred values", () => {
  const d = quote();
  assert.equal(d.kind, "quotation");
  assert.equal(d.docNo, "117");
  assert.equal(d.ref, "PUR/Asha/RFQ-27-0101");
  assert.equal(d.date, "08/12/26");
  assert.equal(d.rfqDate, "05/12/26");
  assert.equal(d.terms.validity, "20/12/26");
  assert.equal(d.party, "ACME_RM");
  assert.equal(d.terms.shipment, "Delivered At Place-DAP");
  assert.equal(d.terms.payment, "45 days from date of invoice-PT45");
  assert.equal(d.gstSplit, "inter");
  assert.equal(d.items.length, 1);
  const it = d.items[0];
  assert.deepEqual([it.name, it.spec, it.code, it.hsn, it.qty, it.unit, it.rate, it.amount, it.gst, it.schedule],
    ["Lactose Monohydrate", "Ph.Eur, BP & USP", "40512", "17021100", 2500, "KG", 210, 525000, 18, "15/01/2027"]);
});

test("quotation ↔ PO from different systems reconcile without false mismatches", () => {
  const q = quote(), p = po();
  p.items = p.items.slice(0, 1); // PO for the quoted item only
  const r = reconcileStage(STAGES[1], q, p);
  assert.equal(r.counts.crit, 0, r.issues.map((i) => i.msg).join("\n"));
  // a real difference is still caught
  p.items[0].gst = 12;
  assert.ok(reconcileStage(STAGES[1], q, p).issues.some((i) => i.sev === "crit" && i.field === "gst"));
});

test("grade split, repairs and flags", () => {
  assert.deepEqual(extractGrade("Propylene Glycol #Ph.Eur, BP & IP"), { name: "Propylene Glycol", spec: "Ph.Eur, BP & IP" });
  assert.deepEqual(extractGrade("Paracetamol IP 500mg"), { name: "Paracetamol 500mg", spec: "IP" });
  assert.deepEqual(extractGrade("Magnesium Stearate"), { name: "Magnesium Stearate", spec: "" });
  assert.equal(extractGrade("Pipette tips").spec, ""); // "ip" inside a word is not a grade
  const d = validateDoc({ items: [
    { name: "1. Lactose 500 KG", qty: null, unit: "", rate: 80, amount: 40000 },
    { name: "Talc", qty: "200 kg", rate: 9000, amount: 45 },
    { name: "Starch", qty: 100, rate: 5000, amount: 5000 },
    { name: "Mannitol", qty: 10, rate: 100, amount: 1180, gst: 18 },
  ], terms: { taxes: "24ABCDE1234F1Z5" } });
  const [a, b, c, e] = d.items;
  assert.deepEqual([a.name, a.qty, a.unit], ["Lactose", 500, "KG"]);
  assert.deepEqual([b.qty, b.unit, b.rate, b.amount], [200, "kg", 45, 9000]);
  assert.ok(b.flags.some((f) => /swapped/.test(f)));
  assert.equal(c.rate, 50);
  assert.equal(e.amount, 1000);
  assert.equal(d.partyGstin, "24ABCDE1234F1Z5");
  assert.ok(!d.terms.taxes || /%/.test(d.terms.taxes));
});

test("term equivalence, references and party names", () => {
  assert.equal(termCompare("Delivered At Place", "Delivered At Place-DAP"), "same");
  assert.equal(termCompare("DAP Sanand", "Delivered at place, Sanand"), "same");
  assert.equal(termCompare("After 60 days from the date of receipt of material", "After 60 days from the date of receipt of material-PT60"), "same");
  assert.equal(termCompare("30 days from invoice", "45 days from invoice"), "different");
  assert.equal(termCompare("Ex-works Ahmedabad", "FOB Mumbai"), "different");
  assert.ok(refMatch("RFQ-26-4018", "RM/Hetal/RFQ-26-4018"));
  assert.ok(!refMatch("RFQ-26-4018", "RFQ-26-4019"));
  assert.ok(samePartyName("INTAS_RM", "Intas Pharmaceuticals Limited"));
  assert.ok(!samePartyName("Sunrise Healthcare Pvt Ltd", "Moonlight Pharma Ltd"));
});

test("sales order print: CGST/SGST vs IGST, amount in words", () => {
  assert.equal(amountInWords(2024906.56), "INR TWENTY LAKH TWENTY FOUR THOUSAND NINE HUNDRED SIX And FIFTY SIX Paise Only");
  assert.equal(amountInWords(10000000), "INR ONE CRORE Only");
  const c = lineCalc({ qty: 10965, rate: 156.5, gst: 18 }, "intra");
  assert.deepEqual(c.taxes.map((t) => [t.label, t.amt]), [["State GST", 154442.03], ["Central GST", 154442.03]]);
  assert.equal(c.total, 2024906.56);
  assert.equal(gstMode({ partyGstin: "27AAACA1111B1Z2" }, { gstin: "24ABCDE1234F1Z5" }), "inter");
  assert.equal(gstMode({ deliveryState: "24-Gujarat" }, { gstin: "24ABCDE1234F1Z5" }), "intra");
  const p = po();
  const { html, grand } = salesOrderHtml({ doc: { ...p, kind: "so", docNo: "SO/1", ref: p.docNo }, po: p, profile: { name: "Sample Traders", gstin: "24ABCDE1234F1Z5" } });
  assert.equal(grand, 767000);
  assert.match(html, /IGST/);
  assert.doesNotMatch(html, /Central GST/);
  assert.match(html, /SEVEN LAKH SIXTY SEVEN THOUSAND/);
  const q = quotationHtml({ doc: quote(), profile: { name: "Sample Traders" } });
  assert.match(q, /Quotation No\./);
  assert.match(q, /RFQ Ref\. No\./);
  assert.match(q, /Inter State/);
});
