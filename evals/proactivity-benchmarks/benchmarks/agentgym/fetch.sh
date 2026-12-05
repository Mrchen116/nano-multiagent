#!/bin/sh
# AgentGym / AgentEval (AgentGym/AgentEval, HF revision 1f090d52ef01)
# AgentEval 只发布各环境的 item_id 清单（已存入 raw/）；任务本体由各环境代码在运行时生成/定义，
# 需按官方仓 https://github.com/WooooDyy/AgentGym 的说明部署各环境后按 item_id 取任务。
for f in alfworld_test babyai_test lmrlgym_maze_test lmrlgym_wordle_test sciworld_test sqlgym_test textcraft_test tool_academia_test tool_movie_test tool_sheet_test tool_todo_test tool_weather_test webarena_test webshop_test; do
  curl -L -o $f.json "https://huggingface.co/datasets/AgentGym/AgentEval/resolve/main/$f.json"
done
