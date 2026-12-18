#!/usr/bin/env python3
"""Machine-local, path-scoped configuration for human-playtest."""

import hashlib
import json
import math
import os
from pathlib import Path
import tempfile


class Error(Exception):
    pass


FIELDS = {"keep_sessions", "inputs", "mode", "screenshots", "lookback_minutes", "interval", "max_seconds", "max_bytes", "audio", "target", "output_root"}
PICKER_FIELDS = {"inputs", "mode", "screenshots", "audio", "interval", "lookback_minutes", "max_bytes", "max_seconds"}


def home():
    base = os.environ.get("FURANKU_SKILLS_HOME")
    return (Path(base).expanduser() if base else Path.home() / ".furanku-skills").resolve() / "human-playtest"


def defaults():
    return {
        "mode": "video",
        "screenshots": False,
        "inputs": True,
        "keep_sessions": 3,
        "interval": 1.0,
        "lookback_minutes": 2,
        "max_seconds": None,
        "max_bytes": None,
        "audio": "microphone",
        "target": None,
        "output_root": str(home() / "sessions"),
    }


def ensure_directory(path):
    path = Path(path)
    missing = []
    current = path
    while not current.exists():
        missing.append(current)
        current = current.parent
    for directory in reversed(missing):
        directory.mkdir(mode=0o700, exist_ok=True)
    return path


def write_json(path, value):
    path = Path(path)
    ensure_directory(path.parent)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            os.fchmod(stream.fileno(), 0o600)
            json.dump(value, stream, indent=2, ensure_ascii=False, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def read_json(path):
    try:
        with Path(path).open(encoding="utf-8") as stream:
            return json.load(stream)
    except (ValueError, OSError) as error:
        raise Error(f"Cannot read JSON at {path}: {error}") from error


def positive_number(value, label):
    try:
        finite = type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        finite = False
    if not finite or value <= 0:
        raise Error(f"{label} must be a positive finite number")


def validate_settings(settings):
    if not isinstance(settings, dict):
        raise Error("Settings must be an object")
    unknown = set(settings) - FIELDS
    if unknown:
        raise Error(f"Unknown settings fields: {', '.join(sorted(unknown))}")
    if "mode" in settings and settings["mode"] not in ("video", "screenshots", "rolling"):
        raise Error("mode must be video, screenshots or rolling")
    keep = settings.get("keep_sessions")
    if keep is not None and (type(keep) is not int or keep < 1):
        raise Error("keep_sessions must be a positive integer or null for unlimited")
    if "inputs" in settings and type(settings["inputs"]) is not bool:
        raise Error("inputs must be true or false")
    if "screenshots" in settings and type(settings["screenshots"]) is not bool:
        raise Error("screenshots must be true or false")
    if "lookback_minutes" in settings:
        positive_number(settings["lookback_minutes"], "lookback_minutes")
        if settings["lookback_minutes"] > 1440:
            raise Error("lookback_minutes cannot exceed 24 hours")
    for field in ("interval", "max_seconds"):
        if field in settings:
            if field == "max_seconds" and settings[field] is None:
                continue
            positive_number(settings[field], field)
    if "max_bytes" in settings and settings["max_bytes"] is not None:
        value = settings["max_bytes"]
        if type(value) is not int or not 0 < value <= 9223372036854775807:
            raise Error("max_bytes must be a positive signed 64-bit integer or null")
    if "audio" in settings and settings["audio"] not in ("microphone", "none"):
        raise Error("audio must be microphone or none")
    if "output_root" in settings:
        value = settings["output_root"]
        if not isinstance(value, str) or not value or not Path(value).expanduser().is_absolute():
            raise Error("output_root must be an absolute path")
    target = settings.get("target")
    if target is not None:
        if not isinstance(target, dict) or set(target) not in ({"type", "id"}, {"type", "id", "rect"}):
            raise Error("target requires type, id and optionally a display rect")
        if target["type"] not in ("window", "display") or type(target["id"]) is not int or target["id"] <= 0:
            raise Error("target requires type window|display and a positive integer id")
        if "rect" in target:
            rect = target["rect"]
            if (target["type"] != "display" or not isinstance(rect, list) or len(rect) != 4
                    or any(type(n) is not int or n < 0 for n in rect) or min(rect[2:]) < 2):
                raise Error("rect requires display-local integer x,y,width,height and at least 2×2 points")
    return settings


def scope_path(value):
    value = Path(value).expanduser()
    if not value.is_absolute():
        raise Error("Stored scope paths must be absolute")
    return value.resolve()


def validate_document(document):
    if not isinstance(document, dict) or set(document) != {"version", "settings", "scopes"}:
        raise Error("Configuration requires only version, settings and scopes")
    if type(document["version"]) is not int or document["version"] != 1:
        raise Error("Configuration version must be 1")
    validate_settings(document["settings"])
    if not isinstance(document["scopes"], list):
        raise Error("scopes must be an array")
    seen = set()
    for entry in document["scopes"]:
        if not isinstance(entry, dict) or set(entry) != {"path", "settings"} or not isinstance(entry["path"], str):
            raise Error("Each scope requires only path and settings")
        path = str(scope_path(entry["path"]))
        if path in seen:
            raise Error(f"Duplicate scope path: {path}")
        seen.add(path)
        validate_settings(entry["settings"])
    return document


def load():
    path = home() / "config.json"
    if not path.exists():
        return {"version": 1, "settings": {}, "scopes": []}
    return validate_document(read_json(path))


def write_layer(settings, scope=None):
    validate_settings(settings)
    document = load()
    if scope is None:
        document["settings"] = dict(settings)
    else:
        path = str(Path(scope).expanduser().resolve())
        document["scopes"] = [entry for entry in document["scopes"] if str(scope_path(entry["path"])) != path]
        document["scopes"].append({"path": path, "settings": dict(settings)})
        document["scopes"].sort(key=lambda entry: entry["path"])
    validate_document(document)
    write_json(home() / "config.json", document)
    return document


def picker_path(project):
    key = hashlib.sha256(os.fsencode(project)).hexdigest()
    return home() / "picker" / f"{key}.json"


def remember_picker(job, settings, source):
    """Keep the original controls, never a resumed part's remaining budget or output path."""
    saved, baseline = {}, {}
    for field in PICKER_FIELDS:
        rows = job["provenance"][field]
        base = next(r["value"] for r in reversed(rows) if r["layer"] not in ("picker", "invocation"))
        value = settings[field]
        # A one-off flag only becomes a preference if edited in the UI.
        if value == job["settings"][field]:
            # Includes the checkbox forced on by --mode screenshots.
            value = rows[-2 if rows[-1]["layer"] == "invocation" else -1]["value"]
        if value != base:
            baseline[field], saved[field] = base, value
    validate_settings(saved)
    write_json(picker_path(job["project_path"]), {"settings": saved, "baseline": baseline, "source": source})


def resolve(path=".", overrides=None, *, picker=False):
    project = Path(path).expanduser().resolve()
    if not project.is_dir():
        raise Error(f"Project path must be an existing directory: {project}")
    document = load()
    overrides = validate_settings(overrides or {})
    layers = [("defaults", None, defaults()), ("global", str(home() / "config.json"), document["settings"])]
    matching = [entry for entry in document["scopes"] if project.is_relative_to(scope_path(entry["path"]))]
    for entry in sorted(matching, key=lambda entry: len(scope_path(entry["path"]).parts)):
        layers.append(("path", str(scope_path(entry["path"])), entry["settings"]))
    extra = {}
    if picker:
        file = picker_path(project)
        extra["picker_path"] = str(file)
        if file.exists():
            try:
                data = read_json(file)
                saved = validate_settings(data["settings"])
                baseline = validate_settings(data["baseline"])
                if saved.keys() != baseline.keys() or not saved.keys() <= PICKER_FIELDS:
                    raise Error("Unexpected picker settings")
                # Changing a configured default supersedes the older choice for that field.
                base = {k: v for _, _, layer in layers for k, v in layer.items()}
                if isinstance(data.get("source"), dict) and "target" not in overrides:
                    extra["picker_source"] = data["source"]
                layers.append(("picker", str(file), {k: v for k, v in saved.items() if base[k] == baseline[k]}))
            except (Error, KeyError, TypeError) as error:
                extra["picker_warning"] = f"Could not load previous settings: {error}"
    layers.append(("invocation", None, overrides))
    effective, provenance = {}, {}
    for kind, source, settings in layers:
        for field, value in settings.items():
            effective[field] = value
            provenance.setdefault(field, []).append({"layer": kind, "source": source, "value": value})
    if effective["mode"] == "screenshots":
        effective["screenshots"] = True
    effective["output_root"] = str(Path(effective["output_root"]).expanduser().resolve())
    return {"project_path": str(project), "settings": effective, "provenance": provenance,
            "config_path": str(home() / "config.json"), **extra}
