(function registerBulkImport(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
    return;
  }

  root.DeeplinkBulkImport = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function createBulkImportModule() {
  const URL_PATTERN =
    /(?:https?:\/\/|intent:|itms-apps:\/\/|itms-services:\/\/|market:\/\/|android-app:\/\/|[a-z][a-z0-9+.-]*:\/\/)[^\s<>"']+/gi;
  const REQUEST_DESCRIPTOR_PATTERN =
    /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+?)(?:\s*\|\|\s*(.+))?$/i;

  function normalizeFileExtension(fileName) {
    const match = String(fileName || "").toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : "";
  }

  function classifyImportKind(fileName, mimeType = "") {
    const extension = normalizeFileExtension(fileName);
    const normalizedMime = String(mimeType || "").toLowerCase();

    if (["xlsx"].includes(extension)) {
      return "xlsx";
    }
    if (["xls"].includes(extension)) {
      return "xls";
    }
    if (["eml"].includes(extension) || normalizedMime.includes("message/rfc822")) {
      return "eml";
    }
    if (["msg"].includes(extension) || normalizedMime.includes("ms-outlook") || normalizedMime.includes("outlook")) {
      return "msg";
    }
    if (["csv", "tsv", "txt", "json", "xml"].includes(extension)) {
      return "text";
    }
    if (["html", "htm"].includes(extension)) {
      return "html";
    }
    if (
      normalizedMime.includes("spreadsheet") ||
      normalizedMime.includes("sheet") ||
      normalizedMime.includes("excel")
    ) {
      return extension === "xls" ? "xls" : "xlsx";
    }
    if (normalizedMime.includes("html")) {
      return "html";
    }
    return "text";
  }

  function stripTrailingPunctuation(value) {
    let text = String(value || "");
    while (/[),.;!?]$/.test(text)) {
      text = text.slice(0, -1);
    }
    return text;
  }

  function decodeCommonHtmlEntities(value) {
    return String(value || "")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&apos;", "'")
      .replaceAll("&nbsp;", " ");
  }

  function decodeUtf8(bytes) {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }

  function decodeLatin1(bytes) {
    return new TextDecoder("latin1", { fatal: false }).decode(bytes);
  }

  function decodeUtf16Le(bytes) {
    try {
      return new TextDecoder("utf-16le", { fatal: false }).decode(bytes);
    } catch (_error) {
      return "";
    }
  }

  function decodeBytesWithCharset(bytes, charset = "utf-8") {
    const normalizedCharset = String(charset || "utf-8").trim().toLowerCase();
    const aliases = {
      utf8: "utf-8",
      "us-ascii": "utf-8",
      ascii: "utf-8",
      latin1: "latin1",
      "latin-1": "latin1",
      "iso-8859-1": "latin1",
      "windows-1252": "latin1"
    };
    const resolvedCharset = aliases[normalizedCharset] || normalizedCharset || "utf-8";

    try {
      return new TextDecoder(resolvedCharset, { fatal: false }).decode(bytes);
    } catch (_error) {
      return decodeUtf8(bytes);
    }
  }

  function looksLikeZip(bytes) {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  }

  function looksLikeCompoundBinary(bytes) {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xb1 &&
      bytes[6] === 0x1a &&
      bytes[7] === 0xe1
    );
  }

  function buildBestEffortBinaryText(bytes) {
    const parts = [decodeUtf8(bytes), decodeLatin1(bytes), decodeUtf16Le(bytes).replace(/\u0000/g, "")];
    return parts
      .map((part) => String(part || "").replace(/\u0000/g, " ").trim())
      .filter((part, index, collection) => part && collection.indexOf(part) === index)
      .join("\n");
  }

  function parseMimeHeaders(headerText) {
    const headers = new Map();
    let currentName = "";

    String(headerText || "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .forEach((line) => {
        if (!line) {
          return;
        }

        if (/^\s/.test(line) && currentName) {
          headers.set(currentName, `${headers.get(currentName)} ${line.trim()}`.trim());
          return;
        }

        const match = line.match(/^([^:]+):\s*(.*)$/);
        if (!match) {
          return;
        }

        currentName = match[1].trim().toLowerCase();
        headers.set(currentName, match[2].trim());
      });

    return headers;
  }

  function splitMimeEntity(entityText) {
    const normalized = String(entityText || "").replace(/\r\n/g, "\n");
    const separatorIndex = normalized.search(/\n\n/);

    if (separatorIndex < 0) {
      return {
        headers: new Map(),
        body: normalized
      };
    }

    return {
      headers: parseMimeHeaders(normalized.slice(0, separatorIndex)),
      body: normalized.slice(separatorIndex + 2)
    };
  }

  function extractMimeParameter(headerValue, parameterName) {
    const escapedName = String(parameterName || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = String(headerValue || "").match(new RegExp(`${escapedName}\\s*=\\s*(?:"([^"]+)"|([^;]+))`, "i"));
    return match ? String(match[1] || match[2] || "").trim() : "";
  }

  function decodeQuotedPrintableText(text, charset = "utf-8") {
    const normalized = String(text || "").replace(/=(\r?\n)/g, "");
    const bytes = [];

    for (let index = 0; index < normalized.length; index += 1) {
      const current = normalized[index];
      const hex = normalized.slice(index + 1, index + 3);

      if (current === "=" && /^[0-9a-f]{2}$/i.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
        continue;
      }

      bytes.push(normalized.charCodeAt(index) & 0xff);
    }

    return decodeBytesWithCharset(Uint8Array.from(bytes), charset);
  }

  function decodeBase64Text(text, charset = "utf-8") {
    const normalized = String(text || "").replace(/\s+/g, "");
    if (!normalized) {
      return "";
    }

    if (typeof Buffer !== "undefined") {
      return decodeBytesWithCharset(Uint8Array.from(Buffer.from(normalized, "base64")), charset);
    }

    if (typeof atob === "function") {
      const binary = atob(normalized);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      return decodeBytesWithCharset(bytes, charset);
    }

    return text;
  }

  function splitMultipartBody(bodyText, boundary) {
    const delimiter = `--${boundary}`;
    return String(bodyText || "")
      .split(delimiter)
      .map((part) => part.replace(/^\s+|\s+$/g, ""))
      .filter((part) => part && part !== "--" && !part.startsWith("--"));
  }

  function decodeEmailEntity(entityText, decodedParts) {
    const { headers, body } = splitMimeEntity(entityText);
    const contentType = headers.get("content-type") || "text/plain";
    const contentDisposition = headers.get("content-disposition") || "";
    const transferEncoding = headers.get("content-transfer-encoding") || "";
    const charset = extractMimeParameter(contentType, "charset") || "utf-8";

    if (/attachment/i.test(contentDisposition)) {
      return;
    }

    if (/multipart\//i.test(contentType)) {
      const boundary = extractMimeParameter(contentType, "boundary");
      if (!boundary) {
        return;
      }

      splitMultipartBody(body, boundary).forEach((part) => {
        decodeEmailEntity(part, decodedParts);
      });
      return;
    }

    let decodedBody = String(body || "");
    if (/quoted-printable/i.test(transferEncoding)) {
      decodedBody = decodeQuotedPrintableText(decodedBody, charset);
    } else if (/base64/i.test(transferEncoding)) {
      decodedBody = decodeBase64Text(decodedBody, charset);
    }

    if (decodedBody.trim()) {
      decodedParts.push(decodedBody);
    }
  }

  function extractEmailText(emailText) {
    const rawText = String(emailText || "");
    const decodedParts = [];

    decodeEmailEntity(rawText, decodedParts);

    const preferredParts = decodedParts.length ? decodedParts : [rawText];

    return preferredParts
      .map((part) => String(part || "").trim())
      .filter((part, index, parts) => part && parts.indexOf(part) === index)
      .join("\n");
  }

  function extractRequestDescriptors(text, sourceName, sourceKind) {
    const records = [];

    String(text || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line, index) => {
        const descriptorMatch = line.match(REQUEST_DESCRIPTOR_PATTERN);
        if (descriptorMatch) {
          records.push({
            request: line,
            url: descriptorMatch[2],
            sourceName,
            sourceKind,
            lineNumber: index + 1,
            excerpt: line
          });
          return;
        }

        if (!line.startsWith("{") || !line.endsWith("}")) {
          return;
        }

        try {
          const parsed = JSON.parse(line);
          if (!parsed || typeof parsed !== "object" || !parsed.url) {
            return;
          }
          const method = String(parsed.method || "GET").toUpperCase();
          const body = parsed.body ? ` || ${String(parsed.body)}` : "";
          const request = `${method} ${String(parsed.url).trim()}${body}`;
          records.push({
            request,
            url: String(parsed.url).trim(),
            sourceName,
            sourceKind,
            lineNumber: index + 1,
            excerpt: line
          });
        } catch (_error) {
          // Ignore malformed JSON lines.
        }
      });

    return records;
  }

  function extractUrlsFromText(text, sourceName, sourceKind) {
    const normalized = decodeCommonHtmlEntities(String(text || ""));
    const records = [];
    URL_PATTERN.lastIndex = 0;

    for (const match of normalized.matchAll(URL_PATTERN)) {
      const raw = stripTrailingPunctuation(match[0] || "");
      if (!raw) {
        continue;
      }

      const start = Math.max(0, (match.index || 0) - 60);
      const end = Math.min(normalized.length, (match.index || 0) + raw.length + 60);
      records.push({
        request: raw,
        url: raw,
        sourceName,
        sourceKind,
        lineNumber: null,
        excerpt: normalized.slice(start, end).replace(/\s+/g, " ").trim()
      });
    }

    return records;
  }

  function aggregateImportRecords(records) {
    const map = new Map();

    (records || []).forEach((record) => {
      const request = String(record?.request || "").trim();
      const url = String(record?.url || "").trim();
      if (!request || !url) {
        return;
      }

      const existing = map.get(request);
      if (existing) {
        existing.occurrences += 1;
        if (record.sourceName && !existing.sources.includes(record.sourceName)) {
          existing.sources.push(record.sourceName);
        }
        if (record.sourceKind && !existing.sourceKinds.includes(record.sourceKind)) {
          existing.sourceKinds.push(record.sourceKind);
        }
        if (record.excerpt && existing.excerpts.length < 3 && !existing.excerpts.includes(record.excerpt)) {
          existing.excerpts.push(record.excerpt);
        }
        return;
      }

      map.set(request, {
        id: "",
        request,
        url,
        selected: true,
        occurrences: 1,
        sources: record.sourceName ? [record.sourceName] : [],
        sourceKinds: record.sourceKind ? [record.sourceKind] : [],
        excerpts: record.excerpt ? [record.excerpt] : []
      });
    });

    return [...map.values()].map((candidate, index) => ({
      ...candidate,
      id: `import-${index + 1}`
    }));
  }

  function readUint16(view, offset) {
    return view.getUint16(offset, true);
  }

  function readUint32(view, offset) {
    return view.getUint32(offset, true);
  }

  function decodeZipText(bytes, entryName) {
    if (String(entryName || "").toLowerCase().endsWith(".rels")) {
      return decodeUtf8(bytes);
    }
    return decodeUtf8(bytes);
  }

  async function defaultInflateRaw(bytes) {
    if (typeof DecompressionStream !== "function") {
      throw new Error("Deflate support is not available in this browser.");
    }

    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const arrayBuffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(arrayBuffer);
  }

  async function readZipEntries(arrayBuffer, options = {}) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    const inflateRaw = options.inflateRaw || defaultInflateRaw;
    let eocdOffset = -1;

    for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset -= 1) {
      if (readUint32(view, offset) === 0x06054b50) {
        eocdOffset = offset;
        break;
      }
    }

    if (eocdOffset < 0) {
      throw new Error("ZIP directory was not found.");
    }

    const entryCount = readUint16(view, eocdOffset + 10);
    const centralDirectoryOffset = readUint32(view, eocdOffset + 16);
    const entries = [];
    let offset = centralDirectoryOffset;

    for (let index = 0; index < entryCount; index += 1) {
      if (readUint32(view, offset) !== 0x02014b50) {
        throw new Error("ZIP central directory entry was malformed.");
      }

      const compressionMethod = readUint16(view, offset + 10);
      const compressedSize = readUint32(view, offset + 20);
      const fileNameLength = readUint16(view, offset + 28);
      const extraLength = readUint16(view, offset + 30);
      const commentLength = readUint16(view, offset + 32);
      const localHeaderOffset = readUint32(view, offset + 42);
      const fileNameBytes = bytes.slice(offset + 46, offset + 46 + fileNameLength);
      const fileName = decodeUtf8(fileNameBytes);

      const localHeaderFileNameLength = readUint16(view, localHeaderOffset + 26);
      const localHeaderExtraLength = readUint16(view, localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localHeaderFileNameLength + localHeaderExtraLength;
      const compressedBytes = bytes.slice(dataStart, dataStart + compressedSize);

      let contentBytes;
      if (compressionMethod === 0) {
        contentBytes = compressedBytes;
      } else if (compressionMethod === 8) {
        contentBytes = await inflateRaw(compressedBytes);
      } else {
        contentBytes = new Uint8Array();
      }

      entries.push({
        name: fileName,
        text: decodeZipText(contentBytes, fileName)
      });

      offset += 46 + fileNameLength + extraLength + commentLength;
    }

    return entries;
  }

  async function extractCandidatesFromUploadedFile(fileDescriptor, options = {}) {
    const sourceName = String(fileDescriptor?.name || "Imported file");
    const sourceKind = classifyImportKind(sourceName, fileDescriptor?.type || "");
    const bytes = fileDescriptor?.arrayBuffer instanceof ArrayBuffer
      ? new Uint8Array(fileDescriptor.arrayBuffer)
      : new Uint8Array();

    let records = [];
    let descriptorRecords = [];
    let urlRecords = [];

    if (sourceKind === "xlsx" && looksLikeZip(bytes)) {
      const entries = await readZipEntries(fileDescriptor.arrayBuffer, options);
      const text = entries
        .filter((entry) => /\.(xml|rels|txt)$/i.test(entry.name))
        .map((entry) => entry.text)
        .join("\n");
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    } else if (sourceKind === "xlsx" && looksLikeCompoundBinary(bytes)) {
      throw new Error(
        `${sourceName} looks like an encrypted or protected Excel workbook. Save it as an unprotected XLSX, CSV, or TSV file first.`
      );
    } else if (sourceKind === "eml") {
      const rawText = fileDescriptor?.text || decodeUtf8(bytes);
      const text = extractEmailText(rawText);
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    } else if (sourceKind === "msg") {
      const text = fileDescriptor?.text || buildBestEffortBinaryText(bytes);
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    } else if (sourceKind === "html") {
      const text = fileDescriptor?.text || decodeUtf8(bytes);
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    } else if (sourceKind === "xls") {
      const text = fileDescriptor?.text || buildBestEffortBinaryText(bytes);
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    } else {
      const text = fileDescriptor?.text || decodeUtf8(bytes);
      descriptorRecords = extractRequestDescriptors(text, sourceName, sourceKind);
      urlRecords = extractUrlsFromText(text, sourceName, sourceKind);
    }

    const descriptorUrls = new Set(descriptorRecords.map((record) => record.url));
    records = [
      ...descriptorRecords,
      ...urlRecords.filter((record) => !descriptorUrls.has(record.url))
    ];

    return aggregateImportRecords(records);
  }

  return {
    URL_PATTERN,
    classifyImportKind,
    aggregateImportRecords,
    extractEmailText,
    extractRequestDescriptors,
    extractUrlsFromText,
    extractCandidatesFromUploadedFile,
    readZipEntries
  };
});
