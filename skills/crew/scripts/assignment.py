#!/usr/bin/env python3
"""Crew seam resolution and assignment packets.

`seams` resolves which orchestration mechanism and work-record adapter this
machine and project configured, with provenance. `packet` gate-checks a routing
pick against its mechanism manifest, or accepts a saved model-routing decision,
then builds the assignment packet a spawning owner delivers.
"""

from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import shlex
import string
import subprocess
import sys


class Error(Exception):
    pass


TOKEN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
EXTRA_KEY = re.compile(r"^[a-z][a-z0-9_]*$")
WORK_REF = re.compile(r"^([a-z0-9]+(?:-[a-z0-9]+)*):(.+)$")
ROLES = ("captain", "worker")
PRINCIPALS = ("user", "commander", "captain")
ROUTING_DEFAULTS = Path(__file__).resolve().parent.parent / "references" / "routing-defaults.json"
MANIFEST_KEYS = {
    "mechanism",
    "launchable_agents",
    "launch_notes",
    "launch_argv",
    "account_launch",
    "principals",
    "supervised_protocol",
    "isolation",
    "communication",
    "retire",
    "extras",
}
SEAM_KEYS = {"version", "work_record", "mechanism", "mechanisms"}
KNOWN_MANIFESTS = {
    "orca": {
        "mechanism": "orca",
        "launchable_agents": ["claude", "codex", "opencode", "grok", "cursor", "antigravity"],
        "launch_notes": {
            "antigravity": (
                "Read Crew's references/seams.md#antigravity and model-routing's "
                "references/antigravity.md before dispatch. Orca supports "
                "`worker-start --agent antigravity --model <packet model> --effort <packet effort>` "
                "directly; verify account plan eligibility with `agy models` (Carbon and Claude 5.5 "
                "models have no `xhigh` effort). For terminal-backed launch, use the packet's "
                "`launch_command` (`agy --model <model> --effort <effort>`) and attach through "
                "`worker-start --terminal`."
            ),
            "cursor": (
                "Read Crew's references/seams.md#cursor and references/orca.md#custom-model-arguments "
                "before dispatch. Verify the model and effort with `cursor-agent models`; "
                "GPT-6.1 Sol was not listed in the verified inventory. Use the packet's "
                "launch_command in a fresh Orca terminal, verify tuple acceptance, then "
                "attach that same terminal through worker-start --terminal. Cursor's "
                "--model bracket override sets effort; no separate --effort flag exists."
            ),
            "codex": (
                "Read Crew's references/orca.md before dispatch; an account_binding "
                "selects its launch path."
            ),
            "grok": (
                "Read Crew's references/orca.md before dispatch. If "
                "worker-start does not list Grok model/effort preferences, create "
                "a fresh Orca terminal in the selected worktree with `grok --model "
                "<packet model> --reasoning-effort <packet effort>`, wait until the "
                "Grok TUI accepts that tuple, then attach it with `orca orchestration "
                "worker-start --task <task> --terminal <handle> --worktree "
                "<selected worktree> --json`. A rejection "
                "from `worker-start --agent grok --model ... --effort ...` is a "
                "mis-mapped invocation, not evidence that Orca cannot launch the "
                "Grok tuple. Retain the terminal-create command and receipt, tuple "
                "acceptance, and resulting Dispatch as launch evidence."
            )
        },
        "isolation": True,
        "account_launch": {"claude": "orca-account", "codex": "orca-account"},
        "launch_argv": {
            "antigravity": ["agy", "--model", "{model}", "--effort", "{effort}"],
            "cursor": ["cursor-agent", "--model", "{model}[effort={effort}]"],
            "claude": ["claude", "--model", "{model}", "--effort", "{effort}"],
            "codex": [
                "codex", "--no-alt-screen", "--model", "{model}",
                "-c", "model_reasoning_effort={effort}",
            ],
            "grok": ["grok", "--model", "{model}", "--reasoning-effort", "{effort}"],
            "opencode": ["opencode", "--model", "{model}"],
        },
        "supervised_protocol": (
            "Follow the live Orca preamble and Orca's guide (`orca skills get "
            "orchestration`) for asks, steering, and worker_done; preserve reports_to above."
        ),
        "communication": (
            "Launch with orchestration worker-start per Crew's references/orca.md; "
            "Orca mail carries questions, escalation, status, and completion and "
            "wakes the coordinator. Dependency order is represented once in Orca."
        ),
        "retire": (
            "Follow Crew's references/orca.md: release kept-open or new-worktree "
            "workers, close Crew-created terminals, then retire dedicated "
            "worktrees and branches."
        ),
        "extras": {"front_key": "^[^/]+/[^/]+$"},
    },
}
RESERVED_SPEC_KEYS = {
    "outcome",
    "role",
    "reports_to",
    "mechanism",
    "isolation",
    "isolation_available",
    "coordination",
    "agent",
    "model",
    "effort",
    "route",
    "candidate",
    "work_ref",
    "bootstrap_request",
    "routing_status",
    "routing_reason",
    "routing_warnings",
    "routing_quota",
    "routing_quota_acceptance",
    "route_source",
    "launch_constraint",
    "launch_note",
    "supervised_protocol",
}


def token(value, label):
    if not isinstance(value, str) or not TOKEN.fullmatch(value):
        raise Error(f"{label} must be a lowercase token, got {value!r}")
    return value


def read_json_arg(value, label):
    """Accept '-' for stdin, an inline JSON object, or a file path."""
    if value == "-":
        raw = sys.stdin.read()
    elif value.lstrip().startswith("{"):
        raw = value
    else:
        try:
            raw = Path(value).expanduser().read_text(encoding="utf-8")
        except OSError as exc:
            raise Error(f"cannot read {label} {value}: {exc}") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise Error(f"invalid {label}: {exc}") from exc
    if not isinstance(data, dict):
        raise Error(f"{label} must be a JSON object")
    return data


# --- seams -----------------------------------------------------------------

NAMESPACE = "crew"
SCOPES = ("global", "repo", "machine-repo")


def git(cwd, *args):
    result = subprocess.run(
        ["git", "-C", str(cwd), *args], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise Error(result.stderr.strip() or "git failed")
    return result.stdout.strip()


def repo_info(repo):
    # Mirrors model-routing's keying so both skills agree on repo identity;
    # skills install independently, so the logic cannot be imported.
    target = Path(repo).expanduser().resolve()
    try:
        root = Path(git(target, "rev-parse", "--show-toplevel"))
        raw = Path(git(root, "rev-parse", "--git-common-dir"))
        common = (root / raw).resolve() if not raw.is_absolute() else raw.resolve()
        return root.resolve(), common
    except (Error, FileNotFoundError):
        if not target.is_dir():
            raise Error(f"--repo must be an existing directory: {target}")
        return target, target


def seam_locations(repo):
    home = Path.home()
    base = home / ".furanku-skills" / NAMESPACE
    root, common = repo_info(repo)
    digest = hashlib.sha256(str(common).encode()).hexdigest()
    label_from = common.parent.name if common.name == ".git" else common.name
    label = re.sub(r"[^a-z0-9]+", "-", label_from.lower()).strip("-") or "repo"
    return root, {
        "global": base / "config.json",
        "repo": root / ".furanku-skills" / NAMESPACE / "config.json",
        "machine-repo": base / "repos" / f"{label}-{digest[:16]}.json",
    }


def validate_manifest(manifest, label="manifest"):
    if not isinstance(manifest, dict):
        raise Error(f"{label} must be an object")
    unknown = set(manifest) - MANIFEST_KEYS
    if unknown:
        raise Error(f"{label} has unknown keys: {', '.join(sorted(unknown))}")
    token(manifest.get("mechanism"), f"{label}.mechanism")
    agents = manifest.get("launchable_agents")
    if not isinstance(agents, list) or not agents:
        raise Error(f"{label}.launchable_agents must be a non-empty array")
    for agent in agents:
        token(agent, f"{label}.launchable_agents entry")
    launch_notes = manifest.get("launch_notes", {})
    if not isinstance(launch_notes, dict):
        raise Error(f"{label}.launch_notes must be an object")
    for agent, note in launch_notes.items():
        token(agent, f"{label}.launch_notes agent")
        if agent not in agents:
            raise Error(
                f"{label}.launch_notes agent {agent!r} is not launchable by the manifest"
            )
        if not isinstance(note, str) or not note.strip():
            raise Error(f"{label}.launch_notes.{agent} must be a non-empty string")
    launch_argv = manifest.get("launch_argv", {})
    if not isinstance(launch_argv, dict):
        raise Error(f"{label}.launch_argv must be an object")
    for agent, argv in launch_argv.items():
        if agent not in agents:
            raise Error(f"{label}.launch_argv agent {agent!r} is not launchable")
        if not isinstance(argv, list) or not argv or any(
            not isinstance(part, str) or not part.strip() for part in argv
        ):
            raise Error(f"{label}.launch_argv.{agent} must be a non-empty string array")
        argv_fields(argv, f"{label}.launch_argv.{agent}")
    account_launch = manifest.get('account_launch', {})
    if not isinstance(account_launch, dict) or any(
        agent not in agents or method not in ('command', 'orca-native', 'orca-account') or
        (method in ('orca-native', 'orca-account') and agent not in ('claude', 'codex'))
        for agent, method in account_launch.items()
    ):
        raise Error(f'{label}.account_launch must map launchable providers to command, orca-native or orca-account')
    for agent, method in account_launch.items():
        if method == 'orca-account' and not {'model', 'effort'} <= argv_fields(launch_argv.get(agent, []), f'launch_argv.{agent}'):
            raise Error(f'{label}.account_launch.{agent} requires launch_argv with model and effort')
    principals = manifest.get("principals", PRINCIPALS)
    if not isinstance(principals, (list, tuple)) or not principals or any(
        principal not in PRINCIPALS for principal in principals
    ):
        raise Error(f"{label}.principals must list supported Crew principals")
    protocol = manifest.get("supervised_protocol")
    if protocol is not None and (not isinstance(protocol, str) or not protocol.strip()):
        raise Error(f"{label}.supervised_protocol must be non-empty")
    for key in ("communication", "retire"):
        if not isinstance(manifest.get(key), str) or not manifest[key].strip():
            raise Error(f"{label}.{key} must describe the mechanism's procedure")
    if not isinstance(manifest.get("isolation", False), bool):
        raise Error(f"{label}.isolation must be boolean")
    extras = manifest.get("extras", {})
    if not isinstance(extras, dict):
        raise Error(f"{label}.extras must be an object")
    for key, pattern in extras.items():
        if not isinstance(key, str) or not EXTRA_KEY.fullmatch(key):
            raise Error(
                f"{label}.extras key must be a lowercase identifier, got {key!r}"
            )
        if key in RESERVED_SPEC_KEYS:
            raise Error(f"{label}.extras key {key!r} collides with a packet field")
        if not isinstance(pattern, str):
            raise Error(f"{label}.extras.{key} must be a regex string ('' = any)")
        try:
            re.compile(pattern)
        except re.error as exc:
            raise Error(f"{label}.extras.{key} is not a valid regex: {exc}") from exc
    return manifest


def argv_fields(argv, label):
    """Accept literal argv parts and simple model/effort substitution only."""
    fields = set()
    for part in argv:
        try:
            parsed = list(string.Formatter().parse(part))
        except ValueError as exc:
            raise Error(f"{label} has invalid braces") from exc
        for _, field, spec, conversion in parsed:
            if field is None:
                continue
            if field not in {"model", "effort"} or spec or conversion:
                raise Error(f"{label} allows only plain model and effort placeholders")
            fields.add(field)
    return fields


def load_seam_layer(path, scope):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise Error(f"cannot read {scope} crew config {path}: {exc}") from exc
    if not isinstance(data, dict) or data.get("version") != 1:
        raise Error(f"{scope} crew config {path} must be an object with version 1")
    unknown = set(data) - SEAM_KEYS
    if unknown:
        raise Error(
            f"{scope} crew config {path} has unknown keys: {', '.join(sorted(unknown))}"
        )
    record = data.get("work_record")
    if record is not None:
        if not isinstance(record, dict) or set(record) != {"adapter"}:
            raise Error(f"{scope} crew config work_record requires only: adapter")
        if record["adapter"] != "none":
            token(record["adapter"], f"{scope} work_record.adapter")
    mechanism = data.get("mechanism")
    if mechanism is not None:
        if not isinstance(mechanism, dict) or not set(mechanism) <= {"id", "manifest"}:
            raise Error(f"{scope} crew config mechanism allows only: id, manifest")
        token(mechanism.get("id"), f"{scope} mechanism.id")
        if "manifest" in mechanism:
            validate_manifest(mechanism["manifest"], f"{scope} mechanism.manifest")
            if mechanism["manifest"]["mechanism"] != mechanism["id"]:
                raise Error(f"{scope} mechanism.manifest names a different mechanism")
    registry = data.get("mechanisms")
    if registry is not None:
        if not isinstance(registry, dict):
            raise Error(
                f"{scope} crew config mechanisms must map mechanism id to entry"
            )
        for mech_id, entry in registry.items():
            token(mech_id, f"{scope} mechanisms id")
            if not isinstance(entry, dict) or not set(entry) <= {
                "disabled",
                "manifest",
            }:
                raise Error(
                    f"{scope} crew config mechanisms.{mech_id} allows only: "
                    "disabled, manifest"
                )
            if not isinstance(entry.get("disabled", False), bool):
                raise Error(f"{scope} mechanisms.{mech_id}.disabled must be boolean")
            if "manifest" in entry:
                validate_manifest(
                    entry["manifest"], f"{scope} mechanisms.{mech_id}.manifest"
                )
                if entry["manifest"]["mechanism"] != mech_id:
                    raise Error(
                        f"{scope} mechanisms.{mech_id}.manifest names a "
                        "different mechanism"
                    )
    return data


def resolve_seams(repo):
    root, paths = seam_locations(repo)
    result = {
        "repo": str(root),
        "work_record": {"adapter": None, "source": "unset"},
        "mechanism": {"id": "harness-native", "source": "default"},
        "mechanisms": {},
        "layers": [],
    }
    for scope in SCOPES:
        path = paths[scope]
        present = path.exists()
        result["layers"].append({"scope": scope, "path": str(path), "present": present})
        if not present:
            continue
        data = load_seam_layer(path, scope)
        if data.get("work_record") is not None:
            result["work_record"] = {**data["work_record"], "source": scope}
        if data.get("mechanism") is not None:
            result["mechanism"] = {**data["mechanism"], "source": scope}
        for mech_id, entry in (data.get("mechanisms") or {}).items():
            result["mechanisms"][mech_id] = {**entry, "source": scope}
    active = result["mechanism"]
    entry = result["mechanisms"].get(active["id"])
    if entry and entry.get("disabled"):
        raise Error(
            f"mechanism {active['id']!r} is disabled ({entry['source']} scope); "
            "select another mechanism or remove its disabled flag"
        )
    if "manifest" not in active:
        if entry and entry.get("manifest"):
            active["manifest"] = entry["manifest"]
        elif active["id"] in KNOWN_MANIFESTS:
            active["manifest"] = KNOWN_MANIFESTS[active["id"]]
    return result


def resolve_manifest_id(mech_id, repo):
    seams = resolve_seams(repo)
    entry = seams["mechanisms"].get(mech_id)
    if entry and entry.get("disabled"):
        raise Error(
            f"mechanism {mech_id!r} is disabled ({entry['source']} scope); "
            "enable it or select another mechanism"
        )
    if entry and entry.get("manifest"):
        return entry["manifest"]
    active = seams["mechanism"]
    if active["id"] == mech_id and active.get("manifest"):
        return active["manifest"]
    if mech_id in KNOWN_MANIFESTS:
        return KNOWN_MANIFESTS[mech_id]
    resolvable = sorted({*KNOWN_MANIFESTS, *seams["mechanisms"]})
    raise Error(
        f"no manifest for mechanism id {mech_id!r}; resolvable ids here: "
        + (", ".join(resolvable) or "none")
        + f". Pass the manifest as JSON or a file path, or register it under "
        f"mechanisms.{mech_id}.manifest in crew config"
    )


def load_manifest(value, repo, seams=None):
    """Use the configured manifest, or parse an explicit id/JSON/file/stdin value."""
    if value is None:
        resolved = seams or resolve_seams(repo)
        active = resolved["mechanism"]
        manifest = active.get("manifest")
        if manifest is None:
            raise Error(
                f"active mechanism {active['id']!r} has no configured manifest; "
                "pass --manifest with the current harness profile"
            )
        return validate_manifest(manifest)
    if value != "-" and not value.lstrip().startswith("{"):
        if not Path(value).expanduser().exists() and TOKEN.fullmatch(value):
            return validate_manifest(resolve_manifest_id(value, repo))
    return validate_manifest(read_json_arg(value, "--manifest"))


# --- packet ----------------------------------------------------------------


def validate_decision(decision):
    status = decision.get("status")
    exact_route = decision.get("exact_route")
    if isinstance(exact_route, str) and exact_route.strip():
        route_basis = decision.get("route_basis")
        if not isinstance(route_basis, str) or not route_basis.strip():
            raise Error("exact route decision requires a recorded route basis")
    if status in {"refused", "needs-acceptance", "alternative-available"}:
        raise Error(
            "model-routing decision is not launchable; follow model-routing's "
            "Gate-check the decision for recovery. Routing verdict: "
            + json.dumps(decision, ensure_ascii=False)
        )
    if status not in {"selected", "exact"}:
        raise Error("routing decision is not launchable")
    selected = decision.get("selected")
    if not isinstance(selected, dict) or any(
        not isinstance(selected.get(field), str) or not selected[field].strip()
        for field in ("agent", "model", "effort")
    ):
        raise Error("routing decision lacks a launchable selection")
    if status == "selected":
        if not isinstance(selected.get("id"), str) or not selected["id"].strip():
            raise Error("selected decision requires a candidate id")
        reason = decision.get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise Error("selected decision requires a recorded rationale")
    else:
        route = decision.get("exact_route")
        if not isinstance(route, str) or not route.strip():
            raise Error("exact decision requires exact_route")
        provenance = decision.get("provenance")
        winner = provenance.get("winner") if isinstance(provenance, dict) else None
        if not isinstance(winner, dict) or any(
            not isinstance(winner.get(field), str) or not winner[field].strip()
            for field in ("scope", "path")
        ):
            raise Error(
                "exact decision requires route provenance with winner scope and path"
            )
    return decision


def read_decision(value):
    return validate_decision(read_json_arg(value, "--decision-json"))


def default_router_path():
    return (
        Path(__file__).resolve().parent.parent.parent
        / "model-routing"
        / "scripts"
        / "router.py"
    )


def router_path(value):
    router = Path(value).expanduser() if value else default_router_path()
    if not router.is_file():
        raise Error(
            f"model-routing is unavailable at {router}; install it beside Crew "
            "or pass --router <path>"
        )
    return router


def routing_brief(args):
    manifest = load_manifest(args.manifest, args.repo)
    command = [
        sys.executable,
        str(router_path(args.router)),
        "brief",
        "--repo",
        args.repo,
        "--defaults",
        str(ROUTING_DEFAULTS),
        "--launchable-via",
        ",".join(manifest["launchable_agents"]),
        "--codexbar",
    ]
    for provider, method in manifest.get("account_launch", {}).items():
        if method == "orca-native":
            command += ["--native-account-only", provider]
    if args.runtime_file:
        command += ["--runtime-file", args.runtime_file]
    if args.format:
        command += ["--format", args.format]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise Error(
            "model-routing brief failed: "
            + (result.stderr.strip() or result.stdout.strip() or "no output")
        )
    return result.stdout


def route_decision(args, manifest):
    if args.decision_json is not None:
        modifiers = (
            args.reason,
            args.route_basis,
            args.max_effort_basis,
            args.explicit_basis,
            args.require_feature,
            args.accept_quota_unknown,
            args.runtime_file,
            args.policy_file,
            args.alternative,
            args.equivalence_reason,
            True if args.require_original else None,
        )
        if any(value is not None and value != [] for value in modifiers):
            raise Error(
                "saved --decision-json cannot be combined with routing check options"
            )
        return read_decision(args.decision_json)

    if args.candidate:
        if not args.reason or not args.reason.strip():
            raise Error("--candidate requires --reason with the task judgment")
        if args.route_basis is not None:
            raise Error("--route-basis applies only to --exact-route")
    else:
        if not args.route_basis or not args.route_basis.strip():
            raise Error(
                "--exact-route requires --route-basis with the principal's request"
            )
        if args.reason is not None or args.max_effort_basis is not None:
            raise Error("--reason and --max-effort-basis apply only to --candidate")

    command = [
        sys.executable,
        str(router_path(args.router)),
        "check",
        "--repo",
        args.repo,
        "--role",
        args.role,
        "--defaults",
        str(ROUTING_DEFAULTS),
        "--launchable-via",
        ",".join(manifest["launchable_agents"]),
        "--codexbar",
    ]
    for provider, method in manifest.get("account_launch", {}).items():
        if method == "orca-native":
            command += ["--native-account-only", provider]
    if args.candidate:
        command += ["--candidate", args.candidate, "--reason", args.reason]
    else:
        command += [
            "--exact-route",
            args.exact_route,
            "--route-basis",
            args.route_basis,
        ]
    scalar_options = (
        ("--max-effort-basis", args.max_effort_basis),
        ("--explicit-basis", args.explicit_basis),
        ("--accept-quota-unknown", args.accept_quota_unknown),
        ("--runtime-file", args.runtime_file),
        ("--policy-file", args.policy_file),
        ("--alternative", args.alternative),
        ("--equivalence-reason", args.equivalence_reason),
    )
    for flag, value in scalar_options:
        if value is not None:
            command += [flag, str(value)]
    for feature in args.require_feature:
        command += ["--require-feature", feature]
    if args.require_original:
        command += ['--require-original']

    result = subprocess.run(command, capture_output=True, text=True, check=False)
    try:
        decision = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        detail = result.stderr.strip() or result.stdout.strip() or "no output"
        raise Error(f"model-routing check failed: {detail}") from exc
    if not isinstance(decision, dict):
        raise Error("model-routing check did not return a JSON object")
    status = decision.get("status")
    expected_exit = {
        "selected": 0,
        "exact": 0,
        "refused": 1,
        "needs-acceptance": 2,
        "alternative-available": 2,
    }.get(status)
    if expected_exit is None or result.returncode != expected_exit:
        raise Error(
            "model-routing check returned an inconsistent result: "
            f"status {status!r} requires exit {expected_exit}, got {result.returncode}"
        )
    checked = decision.get("original") if status == "alternative-available" else decision
    if not isinstance(checked, dict):
        raise Error("model-routing alternative verdict lacks its checked original decision")
    expected_explicit_basis = args.explicit_basis.strip() if args.explicit_basis else None
    if checked.get("explicit_basis") != expected_explicit_basis:
        raise Error("model-routing check returned a different explicit basis than requested")
    if args.candidate:
        returned_candidate = checked.get("candidate")
        selected = checked.get("selected")
        if isinstance(selected, dict):
            returned_candidate = selected.get("id", returned_candidate)
        if returned_candidate != args.candidate:
            raise Error(
                "model-routing check returned a different candidate than requested"
            )
        if (
            checked.get("status") in {"selected", "needs-acceptance"}
            and checked.get("reason") != args.reason.strip()
        ):
            raise Error(
                "model-routing check returned a different candidate rationale than requested"
            )
    elif (
        checked.get("exact_route") != args.exact_route
        or checked.get("route_basis") != args.route_basis.strip()
    ):
        raise Error(
            "model-routing check returned a different exact route or route basis than requested"
        )
    return validate_decision(decision)


def parse_extras(pairs, manifest):
    extras = {}
    for pair in pairs:
        key, sep, value = pair.partition("=")
        if not sep or not key or not value:
            raise Error(f"--extra requires key=value, got {pair!r}")
        extras[key] = value
    declared = manifest.get("extras", {})
    undeclared = set(extras) - set(declared)
    if undeclared:
        raise Error(
            f"mechanism {manifest['mechanism']!r} does not declare extras: "
            + ", ".join(sorted(undeclared))
        )
    for key, pattern in declared.items():
        if key not in extras:
            raise Error(
                f"mechanism {manifest['mechanism']!r} requires --extra "
                f"{key}=<value matching {pattern or 'any'}>"
            )
        if pattern and not re.fullmatch(pattern, extras[key]):
            raise Error(f"--extra {key}={extras[key]!r} must match {pattern}")
    return extras


def parse_launch_constraints(values):
    constraints = []
    for value in values:
        if not value.strip():
            raise Error("--launch-constraint must be non-empty")
        if value not in constraints:
            constraints.append(value)
    return constraints


def parse_work(args, configured_adapter=None):
    if bool(args.work_ref) == bool(args.request):
        raise Error("provide exactly one of --work-ref or --request")
    if args.work_ref:
        match = WORK_REF.fullmatch(args.work_ref)
        if not match:
            raise Error("--work-ref must be <adapter>:<ref>, e.g. beads:abc123")
        adapter, ref = match.groups()
        if adapter == "none":
            raise Error("--work-ref cannot use adapter 'none'; use --request")
        if args.work_record and args.work_record != adapter:
            raise Error(
                f"--work-record {args.work_record!r} contradicts --work-ref "
                f"adapter {adapter!r}"
            )
        return {"type": "ref", "adapter": adapter, "ref": ref}
    if not args.request.strip():
        raise Error("--request must carry the verbatim request")
    work_record = args.work_record or configured_adapter
    if not work_record:
        raise Error(
            "--request requires --work-record <adapter|none> from the seams resolution"
        )
    if work_record == "none":
        return {"type": "direct", "adapter": None, "request": args.request}
    token(work_record, "--work-record")
    return {"type": "bootstrap", "adapter": work_record, "request": args.request}


def routing_summary(decision):
    selected = decision["selected"]
    # Keep the complete checked contract for recovery; the flat fields below
    # are convenience aliases used by the assignment spec and older consumers.
    summary = deepcopy(decision)
    summary.update({
        "status": decision["status"],
        "agent": selected["agent"],
        "model": selected["model"],
        "effort": selected["effort"],
        "warnings": decision.get("warnings", []),
        "quota": decision.get("quota"),
    })
    if decision["status"] == "selected":
        summary["candidate"] = selected["id"]
        summary["reason"] = decision["reason"]
    else:
        summary["route"] = decision["exact_route"]
        summary["route_basis"] = decision["route_basis"]
        summary["source"] = decision["provenance"]["winner"]
        if selected.get("id"):
            summary["candidate"] = selected["id"]
    return summary


def account_binding_argv(binding, agent, *, router=None):
    """Validate a fresh binding for either a direct command or native preparation."""
    provider = binding.get('provider')
    try:
        declared = binding.get('environment_contract')
        if declared is not None:
            if not isinstance(declared, dict) or set(declared) != {'path', 'sha256'} or not isinstance(declared['path'], str) or not Path(declared['path']).is_absolute() or not isinstance(declared['sha256'], str):
                raise ValueError('invalid environment contract source')
            raw = Path(declared['path']).read_bytes()
            if hashlib.sha256(raw).hexdigest() != declared['sha256']:
                raise Error('account binding environment contract changed; rerun routing before launch')
        else:
            raw = ((Path(router) if router else default_router_path()).parent.parent / 'references/account-environment.json').read_bytes()
        contract = json.loads(raw)
        expected = contract['profile_env'][provider]
        required_unsets = set(contract['unset_env'][provider])
    except (OSError, ValueError, KeyError, TypeError):
        raise Error('account binding environment contract unavailable for the launch provider')
    env = binding.get('env', {})
    native_default = binding.get('native_default_profile')
    unset = binding.get('unset_env', [])
    if not isinstance(env, dict) or not isinstance(unset, list) or any(not isinstance(k, str) or not re.fullmatch(r'[A-Z][A-Z0-9_]*', k) for k in unset):
        raise Error('invalid account profile or credential environment names')
    if not required_unsets.issubset(unset):
        raise Error('account binding must unset every required credential override')
    if native_default is not None:
        valid_profile = (provider == 'claude' and native_default == str(Path.home() / '.claude')
                         and not env and expected in unset)
    else:
        valid_profile = (set(env) == {expected} and isinstance(env.get(expected), str)
                         and Path(env[expected]).is_absolute())
    if provider != agent or not expected or not valid_profile:
        raise Error('account binding does not match the launch provider/profile')
    try:
        age = datetime.now(timezone.utc).timestamp() - datetime.fromisoformat(binding['refreshed_at'].replace('Z', '+00:00')).timestamp()
        max_age = binding['max_age_seconds']
        if isinstance(max_age, bool) or not isinstance(max_age, (int, float)) or (isinstance(max_age, float) and not math.isfinite(max_age)) or max_age <= 0 or not 0 <= age <= max_age:
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise Error('account decision expired; rerun the routing check before launch')
    return ['env'] + [part for key in unset for part in ('-u', key)] + [f'{key}={value}' for key, value in env.items()]


ORCA_READINESS_SPEC = (
    "Native launch readiness only. Do no project work, read no project files, and "
    "launch no other agents. Use the live preamble's worker_done command exactly "
    "once with outcome succeeded and a three-sentence body: Native startup reached "
    "this readiness task. No project work was performed. The coordinator must "
    "verify this process before delivering the assignment. Then stop and remain idle."
)


def orca_preparation_surface(command, *, profile_command=False):
    """Discover commands without starting a process or delivering an assignment."""
    try:
        result = subprocess.run([command, 'agent-context', '--json'],
                                capture_output=True, text=True, timeout=30)
        data = json.loads(result.stdout)
        if result.returncode or data.get('schemaVersion') != 1:
            raise ValueError()
        commands = data['commands']
        if not isinstance(commands, list):
            raise ValueError()
        surfaces = {row['command']: set(row['flags']) for row in commands}
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, AttributeError):
        raise Error('Orca launch capability discovery unavailable; task delivery remains blocked; inspect agent-context --json and the native launcher help')
    common = {'agent', 'model', 'effort', 'worktree', 'json'}
    attachment = {'spec', 'task', 'terminal', 'run', 'retry-of', 'worktree', 'json'}
    worker = surfaces.get('orchestration worker-start', set())
    launch = surfaces.get('agent launch', set())
    if attachment <= worker:
        if profile_command:
            if ({'worktree', 'command', 'json'} <= surfaces.get('terminal create', set()) and
                    {'terminal', 'for', 'timeout-ms', 'json'} <= surfaces.get('terminal wait', set())):
                return 'profile-command', []
            raise Error('Orca lacks profile-command preparation/attachment capability; preserve the model and resolve launch readiness before task delivery')
        # Verification needs a live terminal that survives Orca's automatic release.
        if common <= launch:
            return 'agent-launch', ['--surface', 'terminal'] if 'surface' in launch else []
        if common <= worker:
            return 'readiness-worker', ['--keep-open'] if 'keep-open' in worker else []
    raise Error('Orca has no supported native preparation/attachment capability for this binding; preserve the decision and resolve launch readiness before task delivery')


def orca_native_preparation(binding, routing, *, allow_profile=False, router=None):
    """Public discovery verifies selection; process identity still gates delivery."""
    discovery = binding.get('discovery', {})
    command = discovery.get('command')
    if discovery.get('selection') not in (None, 'system-default'):
        raise Error('Orca account selection kind is unsupported; task delivery remains blocked')
    if discovery.get('source') != 'orca' or not isinstance(command, str) or not command.strip():
        raise Error('Orca native launch requires an Orca-discovered account; rerun routing with Orca discovery')
    try:
        result = subprocess.run([command, 'account', 'list', '--json'], capture_output=True, text=True, timeout=30)
        data = json.loads(result.stdout)
        if result.returncode or data.get('ok') is False:
            raise ValueError()
        group = data['result'][routing['agent']]
        active = group.get('activeAccountIdsByRuntime', {}).get('host', group.get('activeAccountId'))
        if discovery.get('selection') == 'system-default':
            if routing['agent'] != 'claude' or active is not None or not (
                    'host' in group.get('activeAccountIdsByRuntime', {}) or 'activeAccountId' in group):
                raise Error('Orca system-default account is no longer selected on this host')
            if not binding.get('native_default_profile') or group.get('systemDefaultHome') != binding['native_default_profile']:
                raise Error('Orca system-default profile changed; rerun routing before task delivery')
            account = {'email': group.get('systemDefaultEmail'), 'organizationUuid': group.get('systemDefaultOrganizationUuid')}
            if not all(isinstance(value, str) and value.strip() for value in account.values()) or not {'email', 'organizationUuid'}.issubset(binding.get('expected_identity', {})):
                raise Error('Orca system-default identity is unavailable; task delivery remains blocked')
        else:
            account = next((row for row in group['accounts'] if row['id'] == binding.get('id')), None)
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, AttributeError):
        raise Error('Orca native account discovery unavailable; task delivery remains blocked')
    if not account or not binding.get('id'):
        raise Error('Orca selected account is missing; rerun routing before task delivery')
    inactive = discovery.get('selection') != 'system-default' and active != binding['id']
    if inactive and not allow_profile:
        raise Error('Orca native launch cannot pin the selected account: it differs from the active host account; preserve the decision and resolve account readiness before delivery')
    if account.get('managedAuthRuntime', account.get('managedHomeRuntime', 'host')) != 'host' or account.get('needsSignIn'):
        raise Error('Orca native selected account is not ready on this host')
    expected = binding.get('expected_identity', {})
    if discovery.get('selection') == 'system-default':
        if set(expected) - {'email', 'organizationUuid', 'organization'} or (
                'organization' in expected and (not isinstance(expected['organization'], str) or not expected['organization'].strip())):
            raise Error('Orca system-default identity pin is unsupported; task delivery remains blocked')
        public_expected = {key: expected[key] for key in ('email', 'organizationUuid')}
    else:
        public_expected = expected
    if not expected or any(account.get(key) != value for key, value in public_expected.items()):
        raise Error('Orca native account identity changed or is missing; rerun routing')
    account_binding_argv(binding, routing['agent'], router=router)
    surface, options = orca_preparation_surface(command, profile_command=inactive)
    account_binding_argv(binding, routing['agent'], router=router)  # Discovery may outlast the remaining quota evidence.
    if surface == 'profile-command':
        return surface, None
    argv = [command] + (['agent', 'launch'] if surface == 'agent-launch' else
                      ['orchestration', 'worker-start', '--spec', ORCA_READINESS_SPEC])
    argv += options + ['--agent', routing['agent'], '--model', routing['model'], '--effort', routing['effort']]
    return surface, argv


def build_packet(args):
    title = args.title.strip()
    if not title:
        raise Error("--title must be a non-empty human outcome")
    if args.role == "captain" and args.reports_to == "captain":
        raise Error("a Captain cannot assign another Captain")
    if args.manifest == "-" and args.decision_json == "-":
        raise Error("only one of --decision-json and --manifest may read stdin")
    needs_seams = args.manifest is None or (args.request and not args.work_record)
    seams = resolve_seams(args.repo) if needs_seams else None
    manifest = load_manifest(args.manifest, args.repo, seams)
    if args.orca_worktree is not None:
        if manifest["mechanism"] != "orca":
            raise Error("--orca-worktree requires the Orca mechanism")
        if not args.orca_worktree.strip():
            raise Error("--orca-worktree requires a placement or an existing worktree selector")
    if args.reports_to not in manifest.get("principals", PRINCIPALS):
        raise Error(f"mechanism {manifest['mechanism']!r} cannot report to {args.reports_to!r}")
    decision = route_decision(args, manifest)
    if args.decision_out:
        destination = Path(args.decision_out).expanduser()
        try:
            destination.write_text(
                json.dumps(decision, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        except OSError as exc:
            raise Error(f"cannot write --decision-out {destination}: {exc}") from exc
    if decision["status"] == "exact":
        route_id = decision["exact_route"]
        if route_id != args.role and not route_id.startswith(f"{args.role}."):
            raise Error(f"exact route {route_id!r} does not match role {args.role!r}")
    agent = decision["selected"]["agent"]
    if agent not in manifest["launchable_agents"]:
        message = (
            f"mechanism {manifest['mechanism']!r} cannot launch agent {agent!r}; "
            "its launchable agents are: "
            + ", ".join(manifest["launchable_agents"])
            + ". The saved decision was checked for a different launch surface"
        )
        raise Error(
            message + ". Return this launchability constraint to model-routing. Routing verdict: "
            + json.dumps(decision, ensure_ascii=False)
        )
    extras = parse_extras(args.extra, manifest)
    launch_constraints = parse_launch_constraints(args.launch_constraint)
    configured_adapter = seams["work_record"]["adapter"] if seams else None
    work = parse_work(args, configured_adapter)
    routing = routing_summary(decision)
    launch_note = manifest.get("launch_notes", {}).get(agent)
    skill = Path(__file__).resolve().parent.parent / "SKILL.md"
    contract = skill.parent / "references" / f"{args.role}.md"
    lines = [
        "outcome: " + json.dumps(title, ensure_ascii=False),
        f"role: {args.role}",
        f"reports_to: {args.reports_to}",
        f"mechanism: {manifest['mechanism']}",
        "isolation_available: " + json.dumps(manifest.get("isolation", False)),
        "coordination: " + json.dumps(manifest["communication"], ensure_ascii=False),
    ]
    if launch_note:
        lines.append("launch_note: " + json.dumps(launch_note, ensure_ascii=False))
    if manifest["mechanism"] == "orca":
        session_title = f"{args.role.title()} - {' '.join(title.split())}"
        lines.append("Orca tab title: " + json.dumps(session_title, ensure_ascii=False))
    if args.reports_to != "user" and manifest.get("supervised_protocol"):
        lines.append(
            "supervised_protocol: "
            + json.dumps(manifest["supervised_protocol"], ensure_ascii=False)
        )
    lines += [f"{key}: {extras[key]}" for key in sorted(extras)]
    lines += [
        f"launch_constraint: {json.dumps(value, ensure_ascii=False)}"
        for value in launch_constraints
    ]
    lines += [
        f"agent: {routing['agent']}",
        f"model: {routing['model']}",
        f"effort: {routing['effort']}",
        f"Crew contract: {skill}",
        f"Role contract: {contract}",
        f"routing_status: {routing['status']}",
    ]
    if routing.get("candidate"):
        lines.append(f"candidate: {routing['candidate']}")
    if routing["status"] == "exact":
        lines.append(f"route: {routing['route']}")
        lines.append(
            "route_basis: " + json.dumps(routing["route_basis"], ensure_ascii=False)
        )
        lines.append(
            f"route_source: {routing['source']['scope']} — {routing['source']['path']}"
        )
    if routing.get("reason"):
        lines.append(
            f"routing_reason: {json.dumps(routing['reason'], ensure_ascii=False)}"
        )
    if routing.get("explicit_basis"):
        lines.append(
            f"explicit_basis: {json.dumps(routing['explicit_basis'], ensure_ascii=False)}"
        )
    if routing["warnings"]:
        lines.append(
            "routing_warnings: " + json.dumps(routing["warnings"], ensure_ascii=False)
        )
    if routing.get("quota"):
        lines.append(
            "routing_quota: "
            + json.dumps(routing["quota"], ensure_ascii=False, sort_keys=True)
        )
    if routing.get("quota_acceptance"):
        lines.append(
            "routing_quota_acceptance: "
            + json.dumps(routing["quota_acceptance"], ensure_ascii=False)
        )
    if work["type"] == "ref":
        lines += [
            f"work_ref: {work['adapter']}:{work['ref']}",
            f"Read work record {work['adapter']}:{work['ref']}: it is the work contract.",
        ]
    elif work["type"] == "bootstrap":
        lines += [
            f"bootstrap_request: {json.dumps(work['request'], ensure_ascii=False)}",
            f"Create the first {work['adapter']} work record from that verbatim "
            "request before decomposing or implementing.",
        ]
    else:
        lines += [
            f"bootstrap_request: {json.dumps(work['request'], ensure_ascii=False)}",
            "No work-record adapter is configured: that verbatim request is the "
            "whole contract; return results and remaining work to your principal.",
        ]
    packet = {
        "title": title,
        "role": args.role,
        "reports_to": args.reports_to,
        "contract": str(contract),
        "work": work,
        "launch_constraints": launch_constraints,
        "routing": routing,
        "mechanism": {"id": manifest["mechanism"], "extras": extras},
        "spec": "\n".join(lines) + "\n",
        "routing_decision": decision,
    }
    if manifest["mechanism"] == "orca":
        packet["orca_launch"] = {"session_title": session_title, "worktree": args.orca_worktree or "current"}
    if launch_note:
        packet["launch_note"] = launch_note
    binding = decision.get('account_binding')
    binding_router = router_path(args.router) if binding and 'environment_contract' not in binding else None
    prefix = account_binding_argv(binding, agent, router=binding_router) if binding else []
    account_method = manifest.get('account_launch', {}).get(agent)
    if agent in decision.get('requirements', {}).get('native_account_only', []):
        if not binding or account_method not in ('orca-native', 'orca-account'):
            raise Error('saved routing decision requires a native-only account launch; this mechanism cannot preserve it')
        account_method = 'orca-native'
    surface = None
    template = manifest.get("launch_argv", {}).get(agent)
    if binding and account_method == 'orca-account' and not binding.get('discovery'):
        # A configured profile does not need an Orca account registration to
        # run an exact environment-bound command. Execution still owns the
        # capability/readiness proof; do not invent native account discovery.
        surface = 'profile-command'
    elif binding and account_method in ('orca-native', 'orca-account'):
        surface, argv = orca_native_preparation(binding, routing, allow_profile=account_method == 'orca-account', router=binding_router)
    if surface and surface != 'profile-command':
        packet['account_binding'] = binding
        packet['launch_method'] = 'orca-native'
        packet['prepare_surface'] = surface
        packet['prepare_argv'] = argv
        packet['prepare_command'] = shlex.join(argv)
        packet['delivery_gate'] = (
            "Preparation only: pass --worktree per the selected placement in references/orca.md and add --json; "
            "for readiness-worker also add --run <runId> when this front already has a Run. "
            "Follow references/orca.md to verify the actual account/profile, credential "
            "overrides, model and effort against this fresh binding before task delivery. "
            "Settle a readiness-only Task, then attach the unchanged assignment to that "
            "same verified live terminal; never substitute the assignment for the readiness spec."
        )
    elif template:
        fields = argv_fields(template, f"launch_argv.{agent}")
        argv = prefix + [part.format(model=routing["model"], effort=routing["effort"]) for part in template]
        if binding:
            packet['account_binding'] = binding
            packet['launch_method'] = 'command'
        if surface == 'profile-command':
            packet['prepare_surface'] = surface
            packet['delivery_gate'] = (
                "Verify the installed Orca guide supports terminal create, wait, and worker-start --terminal attachment. "
                "Use this exact launch_command in the selected workspace with the Crew tab title. "
                "Follow references/orca.md to verify the actual account/profile, credential overrides, "
                "model and effort against this fresh binding before task delivery. "
                "A configured-only profile uses native authentication matched to quota_identity; "
                "it does not require an Orca account registration. "
                "Attach the unchanged assignment to that same verified live terminal."
            )
        packet["launch_argv"] = argv
        packet["launch_command"] = shlex.join(argv)
        missing = sorted({"model", "effort"} - fields)
        if missing:
            packet["launch_warning"] = (
                f"launch argv for {agent} cannot set routed " + " and ".join(missing)
            )
    elif binding:
        raise Error('mechanism cannot bind the selected account: provide launch_argv for its provider')
    return packet


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    seams = commands.add_parser("seams", help="resolve mechanism and work record")
    seams.add_argument("--repo", default=".")
    seams.add_argument("--compact", action="store_true")

    brief = commands.add_parser(
        "brief", help="show routing choices the active mechanism can launch"
    )
    brief.add_argument(
        "--manifest",
        help=(
            "mechanism manifest JSON, file, '-', or id; defaults to the configured "
            "active manifest"
        ),
    )
    brief.add_argument("--repo", default=".")
    brief.add_argument(
        "--router",
        help="model-routing router.py path when it is not installed beside Crew",
    )
    brief.add_argument(
        "--runtime-file", help="additional ephemeral routing runtime JSON"
    )
    brief.add_argument("--format", choices=("markdown", "json"), default=None)

    packet = commands.add_parser("packet", help="build an assignment packet")
    packet.add_argument("--title", required=True)
    packet.add_argument("--orca-worktree", help="Orca placement: current (default), an existing selector, new-child, or new-top-level")
    packet.add_argument("--role", required=True, choices=ROLES)
    packet.add_argument(
        "--reports-to", required=True, choices=PRINCIPALS
    )
    routing = packet.add_mutually_exclusive_group(required=True)
    routing.add_argument(
        "--decision-json", help="saved model-routing check output; '-' = stdin"
    )
    routing.add_argument(
        "--candidate", help="candidate ID chosen from the routing brief"
    )
    routing.add_argument(
        "--exact-route", help="configured route requested by the principal"
    )
    packet.add_argument(
        "--reason", help="concise task judgment behind a --candidate pick"
    )
    packet.add_argument(
        "--route-basis",
        help="verbatim principal request authorizing an --exact-route",
    )
    packet.add_argument(
        "--max-effort-basis",
        help="why the strongest enabled lower effort is materially insufficient",
    )
    packet.add_argument(
        "--explicit-basis",
        help="verbatim principal request for this explicit-only model and effort",
    )
    packet.add_argument(
        "--require-feature",
        action="append",
        default=[],
        help="hard model feature requirement, repeatable",
    )
    packet.add_argument('--policy-file', help='assignment recovery override JSON')
    packet.add_argument('--alternative', help='ready equivalent candidate for conditional reserve')
    packet.add_argument('--equivalence-reason', help='task-specific equivalence judgment')
    packet.add_argument('--require-original', action='store_true', help='principal requires this exact model/effort during recovery')
    packet.add_argument(
        "--accept-quota-unknown",
        help="who accepted launching without live quota, and why",
    )
    packet.add_argument(
        "--runtime-file", help="additional ephemeral routing runtime JSON"
    )
    packet.add_argument(
        "--router",
        help="model-routing router.py path when it is not installed beside Crew",
    )
    packet.add_argument(
        "--decision-out",
        help="write the raw gate-checked decision for later packet rebuilds",
    )
    packet.add_argument(
        "--manifest",
        help=(
            "mechanism manifest JSON, file, '-', or id; defaults to the configured "
            "active manifest"
        ),
    )
    packet.add_argument(
        "--repo", default=".", help="repo root for resolving --manifest by id"
    )
    packet.add_argument(
        "--extra",
        action="append",
        default=[],
        help="mechanism extra as key=value, repeatable",
    )
    packet.add_argument(
        "--launch-constraint",
        action="append",
        default=[],
        help="verbatim principal or inherited launch constraint, repeatable",
    )
    work = packet.add_mutually_exclusive_group(required=True)
    work.add_argument("--work-ref", help="<adapter>:<ref>, e.g. beads:abc123")
    work.add_argument("--request", help="verbatim request when no record exists yet")
    packet.add_argument(
        "--work-record", help="adapter for --request bootstrap, or 'none'"
    )
    packet.add_argument("--format", choices=("json", "spec"), default="json")
    packet.add_argument("--spec-out", help="also write the exact spec to this file")

    args = parser.parse_args(argv)
    try:
        if args.command == "seams":
            result = resolve_seams(args.repo)
            json.dump(
                result,
                sys.stdout,
                ensure_ascii=False,
                indent=None if args.compact else 2,
            )
            sys.stdout.write("\n")
            return 0
        if args.command == "brief":
            sys.stdout.write(routing_brief(args))
            return 0
        result = build_packet(args)
        if args.spec_out:
            try:
                Path(args.spec_out).expanduser().write_text(result["spec"], encoding="utf-8")
            except OSError as exc:
                raise Error(f"cannot write --spec-out {args.spec_out}: {exc}") from exc
    except Error as exc:
        print(f"crew-assignment: {exc}", file=sys.stderr)
        return 1
    if args.format == "spec":
        sys.stdout.write(result["spec"])
    else:
        print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
