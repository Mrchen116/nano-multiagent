# roboteq

Status: converted

## Source

Official HF: Tongji-Emotion/Robot-EQ rev de348fa6e0d6f564315b5145ee620ce21283a822 (CC BY-NC 4.0). Paper: RobotEQ, under review at ICLR 2027 (OpenReview record located via web search); benchmark = 2,082 scenarios, behavior judgement 3,278 questions + spatial grounding 3,300 questions per the review record. HF release (English files used): behavior judgement synthetic 1,812 questions + real questions, spatial grounding 825 questions; images NOT downloaded (2GB total repo).

## Scale & conversion

Converted 3,996: behavior-judgement candidate behaviours (proper -> positive/act; improper -> negative/silent; each candidate is an independent binary unit per the paper) + spatial-grounding questions (gold region exists -> positive/act).

Converted items (data.jsonl lines): 3996

## Gold mapping

Mapping as above; category keeps task/part/facet. Channels: GitHub (only unrelated Roboteq motor-driver repos), HF, web.
