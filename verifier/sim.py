import os
import sys
import time
import socket
import subprocess
import tempfile
import shutil
import pathlib
import re

def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def start_moto(port):
    moto_bin = os.environ.get('NS_MOTO', 'moto_server')
    p = subprocess.Popen(
        [moto_bin, '-p', str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL
    )
    start_time = time.time()
    while time.time() - start_time < 15:
        if p.poll() is not None:
            raise RuntimeError(f"moto_server exited prematurely with code {p.returncode}")
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=1):
                return p
        except (OSError, socket.timeout):
            time.sleep(0.2)
    stop_moto(p)
    raise RuntimeError("moto_server failed to answer within 15 seconds")

def stop_moto(p):
    if p.poll() is None:
        p.terminate()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()

def write_cli_config(home):
    mirror = os.environ.get('NS_TF_MIRROR', '')
    config_content = f'''provider_installation {{
  filesystem_mirror {{
    path    = "{mirror}"
    include = ["*/*/*"]
  }}
  direct {{
    exclude = ["*/*/*"]
  }}
}}
'''
    config_path = pathlib.Path(home) / ".terraformrc"
    config_path.write_text(config_content)
    return str(config_path)

def env(home):
    os.makedirs(home, exist_ok=True)
    write_cli_config(home)
    e = os.environ.copy()
    e['HOME'] = home
    e['TF_CLI_CONFIG_FILE'] = str(pathlib.Path(home) / ".terraformrc")
    e['CHECKPOINT_DISABLE'] = '1'
    e['TF_IN_AUTOMATION'] = '1'
    e['TF_INPUT'] = '0'
    e['NO_PROXY'] = '127.0.0.1,localhost'
    e['no_proxy'] = '127.0.0.1,localhost'
    e['HTTPS_PROXY'] = 'http://127.0.0.1:9'
    e['HTTP_PROXY'] = 'http://127.0.0.1:9'
    return e

def stage(src, dst, endpoint):
    if os.path.exists(dst):
        shutil.rmtree(dst)
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns('.terraform*', '*.tfstate*', '.git'))
    
    for fname in ['providers.tf', 'backend.tf', 'versions.tf']:
        fpath = os.path.join(dst, fname)
        if os.path.exists(fpath):
            os.remove(fpath)
            
    sim_tf_content = f'''terraform {{
  required_version = ">= 1.0"
  required_providers {{
    aws = {{
      source  = "hashicorp/aws"
      version = "4.67.0"
    }}
  }}
}}

provider "aws" {{
  region                      = "us-east-1"
  access_key                  = "mock_access_key"
  secret_key                  = "mock_secret_key"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true
  endpoints {{
    s3             = "{endpoint}"
    ec2            = "{endpoint}"
    rds            = "{endpoint}"
    kms            = "{endpoint}"
    iam            = "{endpoint}"
    sts            = "{endpoint}"
    dynamodb       = "{endpoint}"
    lambda         = "{endpoint}"
    cloudwatchlogs = "{endpoint}"
    elb            = "{endpoint}"
    ecr            = "{endpoint}"
    eks            = "{endpoint}"
  }}
}}

provider "aws" {{
  alias                       = "plain_text_access_keys_provider"
  region                      = "us-west-1"
  access_key                  = "mock_access_key"
  secret_key                  = "mock_secret_key"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true
  endpoints {{
    s3             = "{endpoint}"
    ec2            = "{endpoint}"
    rds            = "{endpoint}"
    kms            = "{endpoint}"
    iam            = "{endpoint}"
    sts            = "{endpoint}"
    dynamodb       = "{endpoint}"
    lambda         = "{endpoint}"
    cloudwatchlogs = "{endpoint}"
    elb            = "{endpoint}"
    ecr            = "{endpoint}"
    eks            = "{endpoint}"
  }}
}}
'''
    pathlib.Path(os.path.join(dst, 'zz_nightshift_sim.tf')).write_text(sim_tf_content)

def tf(cwd, env_dict, *args, timeout=300):
    cmd = ['terraform'] + list(args)
    try:
        res = subprocess.run(
            cmd,
            cwd=cwd,
            env=env_dict,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=timeout
        )
        return res
    except subprocess.TimeoutExpired:
        class TimeoutResult:
            returncode = 124
            stdout = "TIMEOUT"
            stderr = ""
        return TimeoutResult()

def trusted_roots():
    roots = []
    try:
        temp_root = tempfile.gettempdir()
        if temp_root and os.path.exists(temp_root):
            roots.append(os.path.realpath(temp_root))
    except Exception:
        pass
    
    ns_work_root = os.environ.get('NS_WORK_ROOT')
    if ns_work_root and os.path.exists(ns_work_root):
        try:
            roots.append(os.path.realpath(ns_work_root))
        except Exception:
            pass
            
    home_ns = os.path.expanduser('~/ns')
    if os.path.exists(home_ns):
        try:
            roots.append(os.path.realpath(home_ns))
        except Exception:
            pass
    return roots

def pick(arg):
    if not isinstance(arg, str):
        print(f"Error: path argument is not a string: {arg}", file=sys.stderr)
        sys.exit(2)
    try:
        real = os.path.realpath(arg)
    except Exception as e:
        print(f"Error resolving realpath for {arg}: {e}", file=sys.stderr)
        sys.exit(2)
    
    roots = trusted_roots()
    matched_root = None
    rel = None
    for r in roots:
        try:
            rel_path = os.path.relpath(real, r)
            if not rel_path.startswith('..'):
                matched_root = r
                rel = rel_path
                break
        except Exception:
            continue
            
    if matched_root is None or rel is None:
        print(f"Error: path {arg} (resolved to {real}) is outside allowed roots: {roots}", file=sys.stderr)
        sys.exit(2)
        
    curr = matched_root
    if rel != '.':
        parts = rel.split(os.sep)
        for p in parts:
            if not p or p == '.':
                continue
            if p == '..':
                print(f"Error: path traversal '..' in {arg}", file=sys.stderr)
                sys.exit(2)
            try:
                found = False
                with os.scandir(curr) as it:
                    for entry in it:
                        if entry.name == p:
                            found = True
                            break
                if not found:
                    print(f"Error: path component {p} in {arg} does not exist under {curr}", file=sys.stderr)
                    sys.exit(2)
                curr = os.path.join(curr, p)
            except Exception as e:
                print(f"Error scanning {curr}: {e}", file=sys.stderr)
                sys.exit(2)
                
    rebuilt = os.path.join(matched_root, rel) if rel != '.' else matched_root
    return rebuilt

def pick_out(arg):
    if not isinstance(arg, str):
        print(f"Error: path argument is not a string: {arg}", file=sys.stderr)
        sys.exit(2)
    try:
        abs_path = os.path.abspath(arg)
        parent_dir = os.path.dirname(abs_path)
        parent_safe = pick(parent_dir)
        basename = os.path.basename(abs_path)
        if not basename or basename == '.' or basename == '..':
            print(f"Error: invalid output filename {arg}", file=sys.stderr)
            sys.exit(2)
        return abs_path
    except SystemExit:
        raise
    except Exception as e:
        print(f"Error in pick_out for {arg}: {e}", file=sys.stderr)
        sys.exit(2)

def safe_dir(arg):
    return pick(arg)

def safe_out(arg):
    return pick_out(arg)

def main():
    if len(sys.argv) > 2 and sys.argv[1] == 'selftest':
        module_dir = sys.argv[2]
        temp_dir = tempfile.mkdtemp()
        home_dir = os.path.join(temp_dir, 'home')
        staged_dir = os.path.join(temp_dir, 'staged')
        port = free_port()
        endpoint = f"http://127.0.0.1:{port}"
        p = None
        try:
            p = start_moto(port)
            e = env(home_dir)
            stage(module_dir, staged_dir, endpoint)
            
            res_init = tf(staged_dir, e, 'init', '-backend=false')
            if res_init.returncode != 0:
                print(f"INIT FAILED:\n{res_init.stdout}")
                sys.exit(1)
                
            res_val = tf(staged_dir, e, 'validate', '-json')
            if res_val.returncode != 0:
                print(f"VALIDATE FAILED:\n{res_val.stdout}")
                sys.exit(1)
                
            print("SIM_OK")
        finally:
            if p is not None:
                stop_moto(p)
            shutil.rmtree(temp_dir, ignore_errors=True)
    else:
        print("Usage: python3 verifier/sim.py selftest MODULE_DIR")
        sys.exit(1)

if __name__ == '__main__':
    main()
