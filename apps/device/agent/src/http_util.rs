use serde::de::DeserializeOwned;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use tiny_http::{Header, Request, Response, StatusCode};

const MAX_JSON_BODY_BYTES: u64 = 64 * 1024;

#[derive(Serialize)]
pub struct ErrorBody {
    pub error: String,
}

pub fn json_response<T: Serialize>(status: u16, payload: &T) -> Response<Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(payload)
        .unwrap_or_else(|_| b"{\"error\":\"serialization failure\"}".to_vec());
    let header = Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..])
        .expect("valid content-type header");
    Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(header)
}

pub fn error_response(status: u16, msg: impl Into<String>) -> Response<Cursor<Vec<u8>>> {
    json_response(status, &ErrorBody { error: msg.into() })
}

pub fn binary_response(
    status: u16,
    content_type: &[u8],
    body: Vec<u8>,
) -> Response<Cursor<Vec<u8>>> {
    let header = Header::from_bytes(&b"Content-Type"[..], content_type)
        .expect("valid binary content-type header");
    Response::from_data(body)
        .with_status_code(StatusCode(status))
        .with_header(header)
}

fn decode_hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn percent_decode_uri_component(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) =
                (decode_hex_nibble(bytes[i + 1]), decode_hex_nibble(bytes[i + 2]))
            {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_query_map(raw_url: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some((_, query)) = raw_url.split_once('?') {
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            map.insert(
                percent_decode_uri_component(k),
                percent_decode_uri_component(v),
            );
        }
    }
    map
}

pub fn parse_json_body<T: DeserializeOwned>(req: &mut Request) -> Result<T, String> {
    let mut buf = Vec::new();
    req.as_reader()
        .take(MAX_JSON_BODY_BYTES)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取请求体失败：{e}"))?;
    serde_json::from_slice(&buf).map_err(|e| format!("请求 JSON 格式错误：{e}"))
}

/// Parses a JSON request body when non-blank, or falls back to URL query parameters
/// (used by Falcon QuickJS `http` clients that send empty POST bodies with query strings).
pub fn parse_json_or_query<T: DeserializeOwned>(
    req: &mut Request,
    raw_url: &str,
    from_query: impl FnOnce(&HashMap<String, String>) -> Result<T, String>,
) -> Result<T, String> {
    let mut buf = Vec::new();
    req.as_reader()
        .take(MAX_JSON_BODY_BYTES)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取请求体失败：{e}"))?;
    if !buf.iter().all(|b| b.is_ascii_whitespace()) {
        return serde_json::from_slice(&buf).map_err(|e| format!("JSON 格式错误：{e}"));
    }
    let query = parse_query_map(raw_url);
    from_query(&query)
}

fn is_loopback_host(host: &str) -> bool {
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    };
    ["127.0.0.1", "localhost", "[::1]"]
        .iter()
        .any(|allowed| name.eq_ignore_ascii_case(allowed))
}

/// The desktop maps this API to a loopback port on the computer, where any web page can send
/// requests to it. Browsers mark those with `Origin`, and DNS rebinding shows up as a foreign
/// `Host`. The desktop sends neither.
pub fn is_from_web_page(headers: &[Header]) -> bool {
    headers.iter().any(|h| {
        h.field.equiv("Origin") || (h.field.equiv("Host") && !is_loopback_host(h.value.as_str()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_requests_sent_by_web_pages() {
        let check = |pairs: &[(&str, &str)]| {
            let headers: Vec<Header> = pairs
                .iter()
                .map(|(k, v)| Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap())
                .collect();
            is_from_web_page(&headers)
        };
        assert!(!check(&[]));
        for host in ["127.0.0.1:19461", "127.0.0.1", "LOCALHOST:51242", "[::1]:80", "[::1]"] {
            assert!(!check(&[("Host", host)]), "{host}");
        }
        for host in ["evil.example", "evil.example:19461", "127.0.0.1.evil.example:80", ""] {
            assert!(check(&[("host", host)]), "{host}");
        }
        for origin in ["https://evil.example", "null", "http://127.0.0.1:19461"] {
            assert!(check(&[("Host", "127.0.0.1:19461"), ("origin", origin)]), "{origin}");
        }
    }

    #[test]
    fn parses_query_parameters_and_percent_decodes_utf8_paths() {
        let q = parse_query_map(
            "/files/list?path=%2Fuserdisk%2F%E8%AF%8D%E5%BA%93%2FC%2B%2B%20Primer.pdf&fullFs=1",
        );
        assert_eq!(
            q.get("path").map(String::as_str),
            Some("/userdisk/词库/C++ Primer.pdf")
        );
        assert_eq!(q.get("fullFs").map(String::as_str), Some("1"));
    }
}
