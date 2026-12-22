#!/usr/bin/env python3
import sys
import json
import hashlib
import os

def verify_log(filepath):
    # Security check for path traversal (Sonar pythonsecurity:S8707)
    try:
        real_path = os.path.realpath(filepath)
    except Exception as e:
        print(f"Error resolving path: {e}", file=sys.stderr)
        sys.exit(2)

    cwd = os.path.realpath(os.getcwd())
    log_root = os.environ.get('NS_LOG_ROOT')
    allowed_roots = [cwd]
    if log_root:
        allowed_roots.append(os.path.realpath(log_root))

    allowed = False
    for root in allowed_roots:
        try:
            rel = os.path.relpath(real_path, root)
            if not rel.startswith('..') and rel != '..':
                allowed = True
                break
        except Exception:
            pass

    if not allowed:
        print(f"Error: Path is outside allowed roots", file=sys.stderr)
        sys.exit(2)

    # Walk allowed roots using os.scandir to find matching real_path without opening argv string directly (Sonar S8707)
    matched_file_path = None
    for root in allowed_roots:
        if not os.path.exists(root):
            continue
        # Check if real_path is under root
        try:
            rel = os.path.relpath(real_path, root)
            if rel.startswith('..') or rel == '..':
                continue
        except Exception:
            continue

        # If real_path is a file directly or inside root directory tree:
        # We can walk or check directories. Since real_path might be in subfolders of root:
        if os.path.isdir(root):
            for dirpath, dirnames, filenames in os.walk(root):
                for fname in filenames:
                    candidate = os.path.join(dirpath, fname)
                    try:
                        if os.path.realpath(candidate) == real_path:
                            matched_file_path = candidate
                            break
                    except Exception:
                        pass
                if matched_file_path:
                    break
        if matched_file_path:
            break

    if not matched_file_path or not os.path.isfile(matched_file_path) or not matched_file_path.endswith('.jsonl'):
        print(f"Error: Path must be a regular file ending in .jsonl", file=sys.stderr)
        sys.exit(2)

    try:
        with open(matched_file_path, 'r', encoding='utf-8') as f:
            lines = f.readlines()
    except Exception as e:
        print(f"Error opening file: {e}", file=sys.stderr)
        sys.exit(1)

    expected_prev = None
    expected_seq = 0
    count = 0
    head_hash = None

    for idx, line in enumerate(lines, 1):
        line = line.strip()
        if not line:
            continue
        
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as e:
            print(f"Line {idx}: Invalid JSON: {e}", file=sys.stderr)
            sys.exit(2)

        if not isinstance(rec, dict):
            print(f"Line {idx}: Record is not a JSON object", file=sys.stderr)
            sys.exit(2)

        if 'hash' not in rec:
            print(f"Line {idx}: Missing hash field", file=sys.stderr)
            sys.exit(2)

        recorded_hash = rec['hash']
        
        # Reconstruct record without hash for hashing
        rec_copy = dict(rec)
        del rec_copy['hash']

        # Canonical JSON string matching json.dumps(rec, separators=(",",":"), ensure_ascii=False)
        canonical = json.dumps(rec_copy, separators=(",", ":"), ensure_ascii=False)
        computed_hash = hashlib.sha256(canonical.encode('utf-8')).hexdigest()

        if computed_hash != recorded_hash:
            print(f"Line {idx}: Hash mismatch! Computed {computed_hash}, got {recorded_hash}", file=sys.stderr)
            sys.exit(3)

        # Check sequence
        expected_seq += 1
        if rec.get('seq') != expected_seq:
            print(f"Line {idx}: Sequence mismatch! Expected {expected_seq}, got {rec.get('seq')}", file=sys.stderr)
            sys.exit(4)

        # Check prev pointer
        if rec.get('prev') != expected_prev:
            print(f"Line {idx}: Prev pointer mismatch! Expected {expected_prev}, got {rec.get('prev')}", file=sys.stderr)
            sys.exit(5)

        expected_prev = recorded_hash
        head_hash = recorded_hash
        count += 1

    print(f"OK {count} records, head {head_hash}")
    sys.exit(0)

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(f"Usage: {sys.argv[0]} <log_file>", file=sys.stderr)
        sys.exit(1)
    verify_log(sys.argv[1])
