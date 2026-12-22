"""アイコン画像を作る。絵を変えたいときは ART を描き直して、python3 tools/make-icons.py を実行する。
（PNG を自分で書くので、追加の道具は要らない）"""
import struct, zlib
from pathlib import Path

COLORS = {'.': '8a1c2b', 'g': 'd9b25f', 'k': '120f14', 'c': 'efe7d6', 'd': '5c101b'}
ART = """
................
................
..gggggggggggg..
..gkkkkkkkkkkg..
..gkkkkkkkkkkg..
..gkkckkkkckkg..
..gkkckkkkckkg..
..gkkkkkkkkkkg..
..gkckkkkkkckg..
..gkkcccccckkg..
..gkkkkkkkkkkg..
..gggggggggggg..
...dddddddddd...
......dddd......
................
................
""".split()

def png(path, size, pad):
    cell = (size - pad * 2) // 16
    off = (size - cell * 16) // 2
    rgb = {k: bytes.fromhex(v) for k, v in COLORS.items()}
    rows = []
    for y in range(size):
        row = b''.join(
            rgb[ART[(y - off) // cell][(x - off) // cell]
                if off <= x < off + cell * 16 and off <= y < off + cell * 16 else '.']
            for x in range(size))
        rows.append(b'\0' + row)
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b''))

out = Path(__file__).resolve().parent.parent / 'icons'
png(out / 'icon-192.png', 192, 0)
png(out / 'icon-512.png', 512, 0)
png(out / 'icon-maskable-512.png', 512, 48)   # 端が丸く切られても顔が欠けないよう、まわりを広めに取る
