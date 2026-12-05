#!/bin/sh
# ProCIS: official download is a single 5GB zip (per the project README at
# https://github.com/algoprog/ProCIS), exceeding this collection's volume caps, so it is not mirrored here.
# Splits inside: train 2,830,107 / dev 4,165 / future-dev 3,385 / test 100 conversations (project README statistics).
curl -L -o procis.zip "https://archive.org/download/procis/procis.zip"
# unzip procis.zip  # .jsonl splits + Wikipedia corpus
