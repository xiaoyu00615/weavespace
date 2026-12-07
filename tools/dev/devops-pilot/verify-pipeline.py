"""Machine-only verdict. No release or authorization capability."""
import hashlib, json, os, re, sys
from pathlib import Path
root, output = map(Path, sys.argv[1:])
target = "605e6bb69d52f6419f3498a49d27af70e635f8db"
attempt = os.environ["ATTEMPT"]
stages = {k: os.environ[k.upper()] for k in ("preflight", "contract", "mutation", "full")}
out = {"target_sha": target, "orchestrator_sha": os.environ["GITHUB_SHA"], "run_id": os.environ["GITHUB_RUN_ID"], "attempt": attempt, "stages": stages, "verdict": "BLOCKED", "human_release_approval": False}
def require(condition, message):
    if not condition:
        raise ValueError(message)
def artifact(name):
    p = root / f"pilot-{name}-{attempt}"
    require(p.is_dir(), f"missing {name} artifact")
    return p
def file(folder, name):
    hits = list(folder.rglob(name))
    require(len(hits) == 1, f"expected one {name}, got {len(hits)}")
    return hits[0]
def read(folder, name):
    return file(folder, name).read_text(encoding="utf-8-sig")
def tap(folder, name, count):
    s = read(folder, name)
    for k, n in (("tests",count),("pass",count),("fail",0),("cancelled",0),("skipped",0),("todo",0)):
        require(re.findall(rf"(?m)^# {k} (\d+)\s*$",s)==[str(n)], f"invalid {name} {k}")
try:
    pre = artifact("preflight")
    require(read(pre,"product-sha.txt").strip()==target,"preflight target mismatch")
    require(read(pre,"orchestrator-sha.txt").strip()==out["orchestrator_sha"],"orchestrator mismatch")
    if os.environ["GITHUB_REF"].endswith("/wip/devops-event-pilot-negative"):
        require(stages=={"preflight":"failure","contract":"skipped","mutation":"skipped","full":"skipped"},"negative control did not block downstream")
        require(read(pre,"negative-control.txt").strip()=="INTENTIONAL_NEGATIVE_CONTROL","missing intentional failure")
        out["verdict"]="NEGATIVE_CONTROL_BLOCKED_AS_EXPECTED"
    elif all(x=="success" for x in stages.values()):
        c,m,f = map(artifact,("contract","mutation","full"))
        for p in (c,m):
            env=json.loads(read(p,"environment.json"))
            require(env["sha"]==target and env["orchestratorSha"]==out["orchestrator_sha"] and env["fileSystem"]=="NTFS","stage provenance mismatch")
            require("tracked-diff=0" in read(p,"exits.log"),"stage did not restore tracked files")
        tap(c,"contract.tap",12)
        require("contract=0" in read(c,"exits.log"),"contract native exit")
        tap(m,"baseline.tap",12)
        rows=json.loads(read(m,"mutation-results.json"))
        require([r["id"] for r in rows]==["M1-disable-recovery","M2-reopen-write-path","M3-skip-reverification"] and all(r["exit"]==1 and r["killed"] is True and r["failed"] for r in rows),"mutation evidence mismatch")
        require("mutation=0" in read(m,"exits.log"),"mutation native exit")
        e=json.loads(read(f,"ci-environment.json"))
        require(e["sha"]==target and e["orchestratorSha"]==out["orchestrator_sha"],"full provenance mismatch")
        p0=read(f,"ci-p0-verify.log")
        require("UI-F04-01 p0 PASS" in p0,"original full verifier missing")
        p0rows=[json.loads(s) for s in p0.splitlines() if s.startswith("{")]
        require(len(p0rows)==1,"P0 verifier result missing")
        p=p0rows[0]
        require(all(p.get(k)==v for k,v in {"runnerExit":0,"tests":2754,"pass":2751,"fail":0,"cancelled":0,"skipped":2,"todo":1,"suitesDiscovered":155,"suitesLoaded":155,"uniqueSuitesLoaded":155,"suiteMatch":True,"exceptionMatch":True}.items()),"P0 counts or exceptions changed")
        exits=read(f,"ci-exits.log")
        for k in ("temp-check","root-controls","npm-root","npm-shell","typecheck-core","typecheck-apps","build-shell","check-package","palette","browser156-native","browser156-evidence","browser157-native","c07-contract","test-p0","test-p0-verify","tracked-diff","cleanup"):
            require(re.findall(rf"(?m)^{k}=(\d+)\s*$",exits)==["0"],f"full exit missing or failed: {k}")
        tap(f,"ci-c07-contract.log",12)
        a=json.loads(read(f,"assertions.json"))
        require([r["id"] for r in a["results"]]==[f"A{i:02}" for i in range(1,11)] and all(r["ok"] is True for r in a["results"]),"Browser156 results")
        b=json.loads(read(f,"browser157-focus.json"))
        require(b["head"]==target and b["exit"]==0 and len(b["cases"])==4 and all(r["ok"] is True for r in b["cases"]),"Browser157 results")
        out["verdict"]="AUTOMATED_GATES_PASS_HUMAN_R3_REQUIRED"
    else:
        out["reason"]="At least one required job failed, was cancelled or skipped"
    out["evidence_files"]=[{"path":str(p.relative_to(root)),"sha256":hashlib.sha256(p.read_bytes()).hexdigest(),"bytes":p.stat().st_size} for p in sorted(root.rglob("*")) if p.is_file()]
except Exception as exc:
    out["reason"]=str(exc)
finally:
    output.write_text(json.dumps(out,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
print(json.dumps({k:v for k,v in out.items() if k!="evidence_files"},ensure_ascii=False))
sys.exit(0 if out["verdict"] in {"AUTOMATED_GATES_PASS_HUMAN_R3_REQUIRED","NEGATIVE_CONTROL_BLOCKED_AS_EXPECTED"} else 1)
