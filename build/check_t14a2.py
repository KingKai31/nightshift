# T14a2 acceptance (Claude): structural check that pick/pick_out build paths only from scandir entries / regex groups.
import ast, os, sys, tempfile
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "verifier", "sim.py")).read()
tree = ast.parse(src)
fn = {n.name: n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)}
assert "pick" in fn and "pick_out" in fn, "pick/pick_out missing"
pick_src = ast.get_source_segment(src, fn["pick"]); out_src = ast.get_source_segment(src, fn["pick_out"])
assert "scandir" in pick_src and ".path" in pick_src, "pick must use os.scandir entry .path"
assert "join(cur, part)" not in pick_src and "join(matched_root, rel)" not in pick_src and "join(root, rel)" not in pick_src, "pick joins argv parts"
assert "fullmatch" in out_src and ".group(0)" in out_src, "pick_out must return regex group name"
assert "return abs_path" not in out_src and "return arg" not in out_src, "pick_out returns argv value"
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "verifier"))
import sim
d = tempfile.mkdtemp(); os.makedirs(os.path.join(d, "a", "b")); open(os.path.join(d, "a", "b", "f.json"), "w").close()
assert sim.pick(os.path.join(d, "a", "b", "f.json")) == os.path.realpath(os.path.join(d, "a", "b", "f.json"))
assert sim.pick_out(os.path.join(d, "a", "tmpXYZ")) == os.path.join(os.path.realpath(os.path.join(d, "a")), "tmpXYZ")
print("T14A2_OK")
