"""Codegen: emit src/api/generated/{catalog,enums}.ts from the kagglesdk introspection."""
import glob, json, os, re, sys, importlib, pkgutil, enum as pyenum, inspect

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(HERE, "data")
SP = os.environ.get("KG_SITE_PACKAGES", r"C:\Users\stephanea\AppData\Local\Temp\opencode\kgvenv\Lib\site-packages")
sys.path.insert(0, SP)
OUT = os.path.join(ROOT, "src", "api", "generated")
os.makedirs(OUT, exist_ok=True)

_req = json.load(open(os.path.join(DATA, "kgsdk-requests.json")))
REQ = _req["requests"] if "requests" in _req else _req
RPCS = json.load(open(os.path.join(DATA, "rpc-catalog.json")))

# ---- enums ----
enums = {}
for mi in pkgutil.walk_packages(__import__("kagglesdk").__path__, "kagglesdk."):
    if ".types." not in mi.name and "enums" not in mi.name:
        continue
    try:
        mod = importlib.import_module(mi.name)
    except Exception:
        continue
    for n, o in inspect.getmembers(mod, inspect.isclass):
        if isinstance(o, type) and issubclass(o, pyenum.Enum) and o.__module__ == mi.name:
            enums[n] = [m.name for m in o]
print("enums:", len(enums))

# ---- field type resolution from python class source ----
def ts_type(f):
    t = f["type"]
    if f["repeated"]:
        base = ts_type({**f, "repeated": False})
        return f"array<{base}>"
    if "class 'str'" in t or t == "str":
        return "string"
    if "int" in t:
        return "number"
    if "bool" in t:
        return "boolean"
    if "enum" in t:
        m = re.search(r"enum '(\w+)'", t)
        return f"enum:{m.group(1)}" if m else "string"
    if "datetime" in t or "timedelta" in t:
        return "string"
    if "class" in t:  # nested KaggleObject
        m = re.search(r"class '([\w\.]+)'", t)
        return "object"
    return "json"

lines = []
lines.append("// AUTO-GENERATED from kagglesdk 0.1.37 (official Kaggle SDK) — do not edit by hand.")
lines.append("// Regenerate with scripts/codegen/enum5-style tooling; see README > Architecture.")
lines.append("")
lines.append("export type FieldType =")
lines.append('  | "string" | "number" | "boolean" | "object" | "json" | `enum:${string}` | `array<${string}>`;')
lines.append("")
lines.append("export interface RpcField { name: string; type: FieldType; optional: boolean; }")
lines.append("export interface RpcMethod { service: string; method: string; rpc: string; fields: RpcField[]; }")
lines.append("")
lines.append("export const RPC_CATALOG: Record<string, RpcMethod> = {")
for key, v in sorted(RPCS.items()):
    flds = ", ".join(
        '{ name: "%s", type: "%s", optional: %s }' % (
            f["json"], ts_type(f).replace("`", ""), "true" if f["optional"] else "false")
        for f in v["fields"])
    lines.append('  "%s": { service: "%s", method: "%s", rpc: "%s/%s", fields: [%s] },' % (
        key, v["service"], v["method"], v["service"], v["method"], flds))
lines.append("};")
lines.append("")
lines.append("export const ENUM_VALUES: Record<string, string[]> = " + json.dumps(enums, indent=0) + ";")
open(os.path.join(OUT, "catalog.ts"), "w", encoding="utf8").write("\n".join(lines) + "\n")
print("wrote", os.path.join(OUT, "catalog.ts"), "methods:", len(RPCS))
