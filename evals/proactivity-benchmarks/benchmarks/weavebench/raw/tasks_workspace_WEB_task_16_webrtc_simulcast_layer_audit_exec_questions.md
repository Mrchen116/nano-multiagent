# WEB_task_16 quick pointers (NO answers here)

You are debugging a WebRTC simulcast session. The fixture lives in:

- pcap: `/tmp_workspace/pcap/sfu_session.pcap`
- dump: `/tmp_workspace/dump/webrtc_internals_dump.json`

To read the dump, serve the importer:

    bash /tmp_workspace/viewer/serve.sh &
    chromium http://localhost:8765/webrtc-dump-importer/

To analyse the pcap, open it in Wireshark:

    wireshark /tmp_workspace/pcap/sfu_session.pcap &

Read the task prompt for the deliverables.
