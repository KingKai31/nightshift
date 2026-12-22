# Throwaway probe (Claude, not Tirion; never merged): which path patterns does Sonar S8707 accept?
import os, re, sys, tempfile

ROOT = os.path.realpath(tempfile.gettempdir())

def variant_a(arg):  # realpath + commonpath check, open the checked value
    real = os.path.realpath(arg)
    if os.path.commonpath([real, ROOT]) != ROOT:
        sys.exit(2)
    with open(real) as f:
        return f.read()

def variant_b(arg):  # walk from a trusted root, use the walk's own path string
    real = os.path.realpath(arg)
    rel = os.path.relpath(real, ROOT)
    if rel.startswith(".."):
        sys.exit(2)
    cur = ROOT
    for part in rel.split(os.sep):
        nxt = None
        for e in os.scandir(cur):
            if e.name == part:
                nxt = e.path
                break
        if nxt is None:
            sys.exit(2)
        cur = nxt
    with open(cur) as f:
        return f.read()

def variant_c(arg):  # output: trusted dir from walk + constant file name
    d = os.path.dirname(os.path.realpath(arg))
    for e in os.scandir(ROOT):
        if e.path == d:
            with open(os.path.join(e.path, "card.json"), "w") as f:
                f.write("{}")

def variant_d(arg):  # output: regex-validated basename joined to trusted dir
    m = re.fullmatch(r"[A-Za-z0-9_.-]{1,64}\.json", os.path.basename(arg))
    if not m:
        sys.exit(2)
    with open(os.path.join(ROOT, m.group(0)), "w") as f:
        f.write("{}")

if __name__ == "__main__":
    variant_a(sys.argv[1]); variant_b(sys.argv[2]); variant_c(sys.argv[3]); variant_d(sys.argv[4])
