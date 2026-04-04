const test = require("node:test");
const assert = require("node:assert/strict");

const {
  classifyImportKind,
  extractEmailText,
  extractCandidatesFromUploadedFile
} = require("../bulk-import");

function buildStoredZip(entries) {
  const fileParts = [];
  const centralParts = [];
  let localOffset = 0;

  entries.forEach((entry) => {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const dataBytes = Buffer.from(entry.text, "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(dataBytes.length, 18);
    localHeader.writeUInt32LE(dataBytes.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([localHeader, nameBytes, dataBytes]);
    fileParts.push(localRecord);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(dataBytes.length, 20);
    centralHeader.writeUInt32LE(dataBytes.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);

    centralParts.push(Buffer.concat([centralHeader, nameBytes]));
    localOffset += localRecord.length;
  });

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(localOffset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...fileParts, centralDirectory, endRecord]);
}

test("classifyImportKind recognizes text, html, and spreadsheet inputs", () => {
  assert.equal(classifyImportKind("links.txt", "text/plain"), "text");
  assert.equal(classifyImportKind("template.eml", "message/rfc822"), "eml");
  assert.equal(classifyImportKind("template.msg", "application/vnd.ms-outlook"), "msg");
  assert.equal(classifyImportKind("newsletter.html", "text/html"), "html");
  assert.equal(
    classifyImportKind(
      "campaign.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ),
    "xlsx"
  );
  assert.equal(classifyImportKind("legacy.xls", "application/vnd.ms-excel"), "xls");
});

test("extractEmailText decodes quoted-printable multipart email bodies", () => {
  const eml = [
    'Content-Type: multipart/alternative; boundary="abc123"',
    "",
    "--abc123",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Open this link:",
    "<https://click.example.com/open?target=3Daccount&campaign=3Dspring>",
    "--abc123",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    '<a href=3D"https://m.example.com/card?channel=3Demail&amp;view=3Dfull">Review</a>',
    "--abc123--"
  ].join("\r\n");

  const decoded = extractEmailText(eml);

  assert.match(decoded, /https:\/\/click\.example\.com\/open\?target=account&campaign=spring/);
  assert.match(decoded, /https:\/\/m\.example\.com\/card\?channel=email&amp;view=full/);
});

test("extractCandidatesFromUploadedFile keeps request descriptors from text files", async () => {
  const text = [
    "https://links.example.com/open?campaign=spring",
    "POST https://links.example.com/open || campaign=spring&user=123",
    "https://links.example.com/open?campaign=spring"
  ].join("\n");
  const candidates = await extractCandidatesFromUploadedFile({
    name: "links.txt",
    type: "text/plain",
    arrayBuffer: Buffer.from(text, "utf8").buffer.slice(
      Buffer.from(text, "utf8").byteOffset,
      Buffer.from(text, "utf8").byteOffset + Buffer.from(text, "utf8").byteLength
    )
  });

  assert.equal(candidates.length, 3);
  assert.ok(candidates.some((candidate) => candidate.request.startsWith("POST https://links.example.com/open")));
  assert.ok(candidates.some((candidate) => candidate.url === "https://links.example.com/open?campaign=spring"));
});

test("extractCandidatesFromUploadedFile finds links in html email templates", async () => {
  const html = `
    <html>
      <body>
        <a href="https://click.example.com/open?target=card&amp;campaign=mail">Open card</a>
        <p>Fallback: https://m.example.com/card?channel=email</p>
      </body>
    </html>
  `;
  const candidates = await extractCandidatesFromUploadedFile({
    name: "template.html",
    type: "text/html",
    arrayBuffer: Buffer.from(html, "utf8").buffer.slice(
      Buffer.from(html, "utf8").byteOffset,
      Buffer.from(html, "utf8").byteOffset + Buffer.from(html, "utf8").byteLength
    )
  });

  assert.ok(candidates.some((candidate) => candidate.url === "https://click.example.com/open?target=card&campaign=mail"));
  assert.ok(candidates.some((candidate) => candidate.url === "https://m.example.com/card?channel=email"));
});

test("extractCandidatesFromUploadedFile finds deeplinks in quoted-printable eml files", async () => {
  const eml = [
    'Content-Type: multipart/alternative; boundary="abc123"',
    "",
    "--abc123",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "*View Online*",
    "<https://click.example.com/open?target=3Daccount&campaign=3Dspring>",
    "--abc123",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    '<a href=3D"https://mobile.example.com/app/start?flow=3Dinbox&amp;promo=3Dwinter">Start</a>',
    "--abc123--"
  ].join("\r\n");
  const emlBuffer = Buffer.from(eml, "utf8");

  const candidates = await extractCandidatesFromUploadedFile({
    name: "campaign.eml",
    type: "message/rfc822",
    arrayBuffer: emlBuffer.buffer.slice(emlBuffer.byteOffset, emlBuffer.byteOffset + emlBuffer.byteLength)
  });

  assert.ok(candidates.some((candidate) => candidate.sourceKinds.includes("eml")));
  assert.ok(candidates.some((candidate) => candidate.url === "https://click.example.com/open?target=account&campaign=spring"));
  assert.ok(candidates.some((candidate) => candidate.url === "https://mobile.example.com/app/start?flow=inbox&promo=winter"));
  assert.ok(!candidates.some((candidate) => candidate.url.includes("=3D")));
});

test("extractCandidatesFromUploadedFile finds deeplinks in best-effort msg files", async () => {
  const visibleUrl = "https://links.example.com/outlook?campaign=msg";
  const msgBuffer = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.from(`Open ${visibleUrl}`, "utf16le")
  ]);

  const candidates = await extractCandidatesFromUploadedFile({
    name: "campaign.msg",
    type: "application/vnd.ms-outlook",
    arrayBuffer: msgBuffer.buffer.slice(msgBuffer.byteOffset, msgBuffer.byteOffset + msgBuffer.byteLength)
  });

  assert.ok(candidates.some((candidate) => candidate.sourceKinds.includes("msg")));
  assert.ok(candidates.some((candidate) => candidate.url === visibleUrl));
});

test("extractCandidatesFromUploadedFile flags encrypted xlsx files clearly", async () => {
  const encryptedWorkbookBytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);

  await assert.rejects(
    () =>
      extractCandidatesFromUploadedFile({
        name: "protected.xlsx",
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        arrayBuffer: encryptedWorkbookBytes.buffer.slice(
          encryptedWorkbookBytes.byteOffset,
          encryptedWorkbookBytes.byteOffset + encryptedWorkbookBytes.byteLength
        )
      }),
    /encrypted or protected Excel workbook/i
  );
});

test("extractCandidatesFromUploadedFile scans xlsx content for deeplink urls", async () => {
  const zipBuffer = buildStoredZip([
    {
      name: "xl/sharedStrings.xml",
      text: `
        <sst>
          <si><t>https://links.example.com/open?channel=xlsx</t></si>
        </sst>
      `
    },
    {
      name: "xl/worksheets/_rels/sheet1.xml.rels",
      text: `
        <Relationships>
          <Relationship Target="https://m.example.com/account?source=sheet" />
        </Relationships>
      `
    }
  ]);

  const candidates = await extractCandidatesFromUploadedFile({
    name: "bulk.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    arrayBuffer: zipBuffer.buffer.slice(zipBuffer.byteOffset, zipBuffer.byteOffset + zipBuffer.byteLength)
  });

  assert.ok(candidates.some((candidate) => candidate.url === "https://links.example.com/open?channel=xlsx"));
  assert.ok(candidates.some((candidate) => candidate.url === "https://m.example.com/account?source=sheet"));
});
