#!/usr/bin/env python3
"""Build a reproducible installation ZIP from an exact, versioned Git revision."""
import argparse
import hashlib
import pathlib
import re
import subprocess
import zipfile

FILES = (
    "LICENSE", "NOTICE.md", "README.md", "SECURITY.md", "docs/deployment.md",
    "private/config.example.php", "tools/install.php",
    "public/.htaccess", "public/api.php", "public/app.js", "public/index.html",
    "public/robots.txt", "public/style.css",
)
TAG = re.compile(r"v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9][0-9]*))?\Z")
ROOT = "dendrila-visio/"
ARCHIVE = "dendrila-visio-install.zip"
CHECKSUM = "SHA256SUMS.txt"

def git(*args):
    return subprocess.check_output(["git", *args])

def create(tag, output):
    if not TAG.fullmatch(tag):
        raise SystemExit("Expected vX.Y.Z or vX.Y.Z-alpha.N / beta.N / rc.N.")
    revision = git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}").decode().strip()
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise SystemExit("Invalid commit SHA")
    # Explicitly enumerate immutable Git blobs, never the working tree or server data.
    contents = {}
    # Older immutable tags predate MFA. Require the companion files for
    # every revision whose backend supports enrollment, including new tags.
    has_mfa = b"VISIO_ENROLL_CONFIG" in git("show", revision + ":public/api.php")
    extras = ("tools/organizer-mfa.php", "docs/private-review.md") if has_mfa else ()
    for path in FILES + extras:
        entry = git("ls-tree", revision, "--", path).decode().strip()
        if not re.fullmatch(r"100(?:644|755) blob [a-f0-9]{40}\t" + re.escape(path), entry):
            raise SystemExit("Missing or nonregular distribution file: " + path)
        contents[ROOT + path] = git("show", revision + ":" + path)
    contents[ROOT + "VERSION.txt"] = (
        "Dendrila Visio " + tag + "\nGit commit: " + revision +
        "\nSource: https://github.com/jasmin-abernathy/dendrila-visio/tree/" +
        revision + "\n"
    ).encode()
    contents[ROOT + "INSTALLATION.txt"] = (
        "Dendrila Visio — installation\n"
        "1. Extract the entire archive outside the web root.\n"
        "2. Read README.md and docs/deployment.md.\n"
        "3. Run: php tools/install.php /absolute/private/directory https://visio.example.org --interactive\n"
        "4. Configure HTTPS and publish only public/ (including .htaccess).\n"
        "5. Test a call on two networks and configure STUN/TURN when necessary.\n"
        "Never publish the configuration, SQLite database, organizer code or the complete archive as a web root.\n"
    ).encode()
    output.mkdir(parents=True, exist_ok=True)
    target = output / ARCHIVE
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for path, data in sorted(contents.items()):
            info = zipfile.ZipInfo(path, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data, compresslevel=9)
    with zipfile.ZipFile(target) as z:
        assert z.testzip() is None
        assert set(z.namelist()) == set(contents) and len(z.namelist()) == len(contents)
        assert all(z.read(path) == data for path, data in contents.items())
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    (output / CHECKSUM).write_text(digest + "  " + ARCHIVE + "\n", encoding="ascii")
    print(f"{tag}: {revision}; {len(contents)} files; SHA256 {digest}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path("dist"))
    args = parser.parse_args()
    create(args.tag, args.output)
