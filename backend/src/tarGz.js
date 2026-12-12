// Petit utilitaire tar.gz (sans dépendance externe)
// Entrées : [{ name: "chemin/fichier", data: Buffer }]

import zlib from "zlib";

function writeOctal(buf, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, "0");
  buf.write(text, offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

function tarHeader(name, size, mtime, type = "0") {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");

  // mode 0644
  writeOctal(header, 100, 8, 0o644);
  // uid / gid
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  // size
  writeOctal(header, 124, 12, size);
  // mtime
  writeOctal(header, 136, 12, Math.floor(mtime / 1000));
  // checksum placeholder spaces
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  // magic ustar
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");

  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum = sum + header[i];
  }
  writeOctal(header, 148, 7, sum);
  // le champ checksum se termine souvent par NUL + espace
  header[155] = 0x20;

  return header;
}

function padTo512(size) {
  const rem = size % 512;
  if (rem === 0) {
    return Buffer.alloc(0);
  }
  return Buffer.alloc(512 - rem);
}

// En-tête POSIX PAX pour les chemins qui ne tiennent pas dans le champ ustar.
function paxPath(name) {
  const value = " path=" + name + "\n";
  const bytes = Buffer.byteLength(value);
  let length = bytes + 1;
  while (bytes + String(length).length !== length) {
    length = bytes + String(length).length;
  }
  return Buffer.from(String(length) + value, "utf8");
}

export function createTarGz(entries) {
  const parts = [];
  const now = Date.now();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data || "");
    let name = entry.name;
    if (Buffer.byteLength(name) > 100 || /[^\x20-\x7e]/.test(name)) {
      const pax = paxPath(name);
      parts.push(tarHeader("PaxHeaders/" + i, pax.length, now, "x"), pax, padTo512(pax.length));
      name = "PaxFile/" + i;
    }
    parts.push(tarHeader(name, data.length, now));
    parts.push(data);
    parts.push(padTo512(data.length));
  }

  // deux blocs vides = fin d'archive tar
  parts.push(Buffer.alloc(1024));

  const tar = Buffer.concat(parts);
  return zlib.gzipSync(tar);
}
