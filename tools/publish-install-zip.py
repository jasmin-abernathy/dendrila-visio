#!/usr/bin/env python3
"""Publish checked installation assets and refresh the README's latest download link."""
import argparse
import base64
import hashlib
import json
import pathlib
import re
import subprocess
import time

REPO = "jasmin-abernathy/dendrila-visio"
ARCHIVE = "dendrila-visio-install.zip"
CHECKSUM = "SHA256SUMS.txt"
TAG = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(alpha|beta|rc)\.(0|[1-9][0-9]*))?\Z")
MARKER = re.compile(r"(<!-- installation-download:start -->\n)[\s\S]*?(\n<!-- installation-download:end -->)")

def gh(*args, data=None):
    return subprocess.check_output(["gh", *args], input=data)

def api(path):
    return json.loads(gh("api", path))

def releases():
    return [release for page in json.loads(gh("api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100")) for release in page]

def version(tag):
    m = TAG.fullmatch(tag)
    if not m:
        return None
    major, minor, patch, kind, number = m.groups()
    return int(major), int(minor), int(patch), {"alpha": 0, "beta": 1, "rc": 2, None: 3}[kind], int(number or 0)

def assets(release):
    return {a["name"]: a for a in release.get("assets", []) if a.get("state") == "uploaded" and a.get("size", 0) > 0}

def publish(tag, output):
    if version(tag) is None:
        raise SystemExit("Unexpected tag")
    files = [output / ARCHIVE, output / CHECKSUM]
    digest = hashlib.sha256(files[0].read_bytes()).hexdigest()
    if files[1].read_text(encoding="ascii") != digest + "  " + ARCHIVE + "\n":
        raise SystemExit("Invalid archive checksum")
    published = releases()
    release = next((r for r in published if r["tag_name"] == tag), None)
    if release is None:
        # Keep release-specific changes, not just a generic installation description.
        earlier = [(version(r["tag_name"]), r["tag_name"]) for r in published
                   if not r["draft"] and r.get("published_at") and version(r["tag_name"]) is not None
                   and version(r["tag_name"]) < version(tag)]
        args = ["release", "create", tag, "--repo", REPO, "--verify-tag",
                "--title", "Dendrila Visio " + tag, "--generate-notes",
                "--notes", "Archive d'installation PHP/SQLite et somme SHA-256. Consultez le README et le guide de déploiement. Quatre participants recommandés, cinq à huit expérimentaux. Aucun secret d'instance inclus."]
        if earlier:
            args += ["--notes-start-tag", max(earlier)[1]]
        if "-" in tag:
            args += ["--prerelease", "--latest=false"]
        gh(*args, *map(str, files))
    else:
        # Never change the contents of an already published asset.
        existing = assets(release)
        for path in files:
            asset = existing.get(path.name)
            if asset is None:
                gh("release", "upload", tag, str(path), "--repo", REPO)
                continue
            expected = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
            if asset.get("digest"):
                if asset["digest"] != expected:
                    raise SystemExit("Existing asset differs; refusing overwrite: " + path.name)
            else:
                import tempfile
                with tempfile.TemporaryDirectory() as tmp:
                    gh("release", "download", tag, "--repo", REPO, "--pattern", path.name, "--dir", tmp)
                    if (pathlib.Path(tmp) / path.name).read_bytes() != path.read_bytes():
                        raise SystemExit("Existing asset differs; refusing overwrite: " + path.name)
    release = api(f"repos/{REPO}/releases/tags/{tag}")
    for path in files:
        asset = assets(release).get(path.name)
        if not asset or asset["size"] != path.stat().st_size:
            raise SystemExit("Upload verification failed: " + path.name)
        if asset.get("digest") and asset["digest"] != "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest():
            raise SystemExit("Upload digest mismatch")
    print("Release assets verified:", release["html_url"])

def update_readme():
    candidates = [(version(r["tag_name"]), r) for r in releases()
                  if version(r["tag_name"]) is not None and not r["draft"] and r.get("published_at")
                  and {ARCHIVE, CHECKSUM} <= assets(r).keys()]
    if not candidates:
        raise SystemExit("No published installation archive")
    _, release = max(candidates, key=lambda x: x[0])
    tag = release["tag_name"]
    url = f"https://github.com/{REPO}/releases/download/{tag}"
    line = f"[**Télécharger Dendrila Visio — {tag} (ZIP d'installation)**]({url}/{ARCHIVE}) · [SHA-256]({url}/{CHECKSUM})"
    for attempt in range(3):
        data = api(f"repos/{REPO}/contents/README.md?ref=main")
        old = base64.b64decode(data["content"]).decode("utf-8")
        new, count = MARKER.subn(lambda m: m.group(1) + line + m.group(2), old)
        if count != 1:
            raise SystemExit("README download marker missing or duplicated")
        if new == old:
            print("README already points to", tag)
            return
        payload = {"message": "Update installation download to " + tag, "sha": data["sha"],
                   "branch": "main", "content": base64.b64encode(new.encode()).decode()}
        try:
            gh("api", "--method", "PUT", f"repos/{REPO}/contents/README.md", "--input", "-", data=json.dumps(payload).encode())
            print("README updated to", tag)
            return
        except subprocess.CalledProcessError:
            if attempt == 2:
                raise
            time.sleep(2)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path("dist"))
    args = parser.parse_args()
    publish(args.tag, args.output)
    update_readme()
