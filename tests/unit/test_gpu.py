#!/usr/bin/env python3
"""hw_from_vainfo: which video formats Jellyfin may hand to the GPU, read from vainfo.
Run: python3 tests/unit/test_gpu.py   (no dependencies; loads just that function from server/main.py)"""
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
src = (HERE.parent.parent / "server" / "main.py").read_text()
start = src.index("VAAPI_DECODE = [")
end = src.index("def gpu_transcoding(")
ns = {"re": re, "os": __import__("os")}
exec(src[start:end], ns)
hw = ns["hw_from_vainfo"]

line = lambda p, e: f"      {p:<32}:\t{e}"
OLD_INTEL = "\n".join([line("VAProfileMPEG2Main", "VAEntrypointVLD"), line("VAProfileH264Main", "VAEntrypointVLD"),
                       line("VAProfileH264High", "VAEntrypointVLD"), line("VAProfileH264High", "VAEntrypointEncSlice"),
                       line("VAProfileVC1Advanced", "VAEntrypointVLD"), line("VAProfileNone", "VAEntrypointVideoProc")])
AMD = "\n".join([line("VAProfileH264High", "VAEntrypointVLD"), line("VAProfileH264High", "VAEntrypointEncSlice"),
                 line("VAProfileHEVCMain", "VAEntrypointVLD"), line("VAProfileHEVCMain10", "VAEntrypointVLD"),
                 line("VAProfileVP9Profile0", "VAEntrypointVLD"), line("VAProfileVP9Profile2", "VAEntrypointVLD"),
                 line("VAProfileAV1Profile0", "VAEntrypointVLD")])
DECODE_ONLY = line("VAProfileH264High", "VAEntrypointVLD")

cases = [
    ("Intel Gen11 (real vainfo)", (HERE / "vainfo-intel-gen11.txt").read_text(),
     {"codecs": ["h264", "hevc", "mpeg2video", "vc1", "vp8", "vp9"], "hevc10": True, "vp910": True, "encode": True}),
    ("old Intel without HEVC", OLD_INTEL, {"codecs": ["h264", "mpeg2video", "vc1"], "hevc10": False, "vp910": False, "encode": True}),
    ("AMD with AV1", AMD, {"codecs": ["h264", "hevc", "vp9", "av1"], "hevc10": True, "vp910": True, "encode": True}),
    ("decode only", DECODE_ONLY, {"codecs": ["h264"], "hevc10": False, "vp910": False, "encode": False}),
    ("vainfo failed", "vaInitialize failed with error code -1 (unknown libva error),exit", None),
    ("empty", "", None),
]
bad = 0
for name, text, want in cases:
    got = hw(text)
    ok = got == want
    bad += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"\n     got  {got}\n     want {want}"))
print("PASS gpu" if not bad else f"FAIL gpu ({bad})")
raise SystemExit(1 if bad else 0)
