# procis

Status: fetch_script_only — exceeds volume cap

## Source

Official: GitHub algoprog/ProCIS (SIGIR 2024, arXiv:2405.06460). README: dataset download is a single 5GB zip at archive.org/download/procis/procis.zip containing all splits + Wikipedia corpus — over the volume caps, not mirrored. fetch.sh contains the official command. README statistics: train 2,830,107 / dev 4,165 / future-dev 3,385 / test 100 conversations.

## Scale & conversion

Mapping (for when fetched): conversations with pooled relevant documents = proactive retrieval opportunities (positive/act); the npDCG protocol penalizes engaging at wrong moments. Channels: GitHub, HF (no dataset), web, archive.org link from README.

Converted items (data.jsonl lines): —

## Gold mapping


