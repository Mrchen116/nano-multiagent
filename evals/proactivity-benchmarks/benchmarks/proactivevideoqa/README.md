# proactivevideoqa

Status: converted

## Source

Official: GitHub yellow-binary-tree/ProactiveVideoQA + HF wangyueqian/ProactiveVideoQA rev 7f59bce2a6cdf40b8a895767aac7a52a92136c5f (license not stated on card). Paper arXiv:2507.09313. Annotations: WEB 500 + EGO 326 + TV 500 + VAD 101 = 1,427 examples, 3,510 reply turns (paper statistics; anno.json files stored in raw/). Videos (43GB of zips) NOT downloaded.

## Scale & conversion

Converted 1,427, all positive.

Converted items (data.jsonl lines): 1427

## Gold mapping

Mapping: question is posed at video start; ground-truth reply turns mark when the answer becomes available -> should_surface=true, act. No negative items in the annotation release. Channels: GitHub, HF, web.
