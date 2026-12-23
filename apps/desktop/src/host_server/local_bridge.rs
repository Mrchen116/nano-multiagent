use super::*;

pub(super) type BoxedIpcRead = Pin<Box<dyn AsyncRead + Send>>;
pub(super) type BoxedIpcWrite = Pin<Box<dyn AsyncWrite + Send>>;

pub(super) async fn connect_local_bridge_ipc(endpoint: &str) -> Result<(BoxedIpcRead, BoxedIpcWrite), String> {
    #[cfg(unix)]
    {
        let stream = tokio::net::UnixStream::connect(endpoint)
            .await
            .map_err(|e| e.to_string())?;
        let (r, w) = tokio::io::split(stream);
        return Ok((Box::pin(r), Box::pin(w)));
    }
    #[cfg(windows)]
    {
        let mut attempts = 0;
        let client = loop {
            match tokio::net::windows::named_pipe::ClientOptions::new().open(endpoint) {
                Ok(c) => break c,
                Err(e) if e.raw_os_error() == Some(231) && attempts < 20 => {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                Err(e) => return Err(e.to_string()),
            }
        };
        let (r, w) = tokio::io::split(client);
        return Ok((Box::pin(r), Box::pin(w)));
    }
    #[allow(unreachable_code)]
    Err("Unsupported platform".to_string())
}

pub(super) async fn write_local_bridge(writer: &mut BoxedIpcWrite, method: LocalBridgeMethod, mut fields: Value) -> std::io::Result<()> {
    fields["method"] = json!(method.name());
    if !method.valid(&fields) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid local bridge request"));
    }
    let mut frame = serde_json::to_vec(&fields)?;
    frame.push(b'\n');
    writer.write_all(&frame).await
}

pub(crate) async fn ping_local_bridge_with_timeout(
    endpoint: &str,
    timeout_dur: Duration,
) -> Option<Value> {
    let Ok(Ok((reader, mut writer))) =
        tokio::time::timeout(timeout_dur, connect_local_bridge_ipc(endpoint)).await
    else {
        return None;
    };
    write_local_bridge(&mut writer, LocalBridgeMethod::Ping, json!({"id":"ping"}))
        .await
        .ok()?;
    let mut lines = BufReader::new(reader).lines();
    let line = tokio::time::timeout(timeout_dur, lines.next_line())
        .await
        .ok()?
        .ok()??;
    let parsed: Value = serde_json::from_str(&line).ok()?;
    if parsed["id"] == "ping" && LocalBridgeReply::Ping.valid(&parsed) {
        Some(parsed["result"].clone())
    } else {
        None
    }
}

pub(crate) async fn ping_local_bridge(endpoint: &str) -> Option<Value> {
    ping_local_bridge_with_timeout(endpoint, Duration::from_millis(600)).await
}
