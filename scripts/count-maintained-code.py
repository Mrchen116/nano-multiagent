"""Count maintained physical source lines in one or more Git revisions."""

import subprocess
import sys
from pathlib import PurePosixPath


EXTENSIONS = set(
    """
ts mts tsx js cjs mjs jsx rs swift cs py sql sh ps1 html css iss tla bash
mm c m cc go rb zsh cpp h cxx kt java patch diff
""".split()
)
GENERATED = {
    "apps/desktop/src/generated_contracts.rs",
    "packages/product-contracts/src/intelligent-ui-catalog.ts",
    "packages/product-contracts/src/generated/legacy-card-schema.ts",
    "src/IM/frontend/src/features/chat/interactive/types.ts",
    "src/IM/ios/NanoIM/Client/GeneratedContracts.swift",
    "src/IM/ios/NanoIM/Resources/InteractiveRuntime.js",
}


def count(ref: str) -> tuple[int, int]:
    """Count tracked files and source lines, including blanks and comments."""
    tree = subprocess.check_output(["git", "ls-tree", "-rz", ref])
    files = lines = 0
    with subprocess.Popen(
        ["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as blobs:
        for entry in tree.split(b"\0"):
            if not entry:
                continue
            metadata, name = entry.decode().split("\t", 1)
            mode, _, oid = metadata.split()
            if (
                mode not in {"100644", "100755"}
                or name in GENERATED
                or name.startswith("docs/")
            ):
                continue
            if "/assets/skills/" in name and "/skills/nano-" not in name:
                continue
            suffix = PurePosixPath(name).suffix[1:].lower()
            workflow = name.startswith(".github/workflows/") and suffix in {
                "yaml",
                "yml",
            }
            if suffix and suffix not in EXTENSIONS and not workflow:
                continue
            blobs.stdin.write((oid + "\n").encode())
            blobs.stdin.flush()
            size = int(blobs.stdout.readline().split()[2])
            data = blobs.stdout.read(size)
            blobs.stdout.read(1)  # Git's delimiter after the blob.
            if suffix or data.startswith(b"#!"):
                files += 1
                lines += len(data.splitlines())
        blobs.stdin.close()
    if blobs.returncode:
        raise subprocess.CalledProcessError(blobs.returncode, blobs.args)
    return files, lines


if __name__ == "__main__":
    for revision in sys.argv[1:] or ["HEAD"]:
        files, lines = count(revision)
        print(f"{revision}\t{files} files\t{lines} lines")
