#!/bin/sh
# CUA-Universe (tingtingg/CUA-Universe, HF revision 1f60a874212d)
# 任务数据打包在 cua_gym_data.tar 分片（共 18 片、约 74.7 GB）+ VM 镜像中，远超本集合 100MB 原始体积上限，故只提供获取脚本。
# 下载全部数据分片（约 74.7 GB，请预留磁盘）：
for i in 001 002 003 004 005 006 007 008 009 010 011 012 013 014 015 016 017 018; do
  curl -L -o cua_gym_data.tar.part-$i "https://huggingface.co/datasets/tingtingg/CUA-Universe/resolve/main/archive/cua_gym_data.tar.part-$i"
done
cat cua_gym_data.tar.part-* > cua_gym_data.tar
# VM 镜像（可选）：curl -L -o CUA-Universe.qcow2.zst "https://huggingface.co/datasets/tingtingg/CUA-Universe/resolve/main/vm/CUA-Universe.qcow2.zst"
