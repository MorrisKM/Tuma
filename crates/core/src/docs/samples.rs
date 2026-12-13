//! Code samples for the docs: each HTTP request as cURL, JavaScript and Python, written by [`crate::codegen`].
//!
//! They are made from the docs model, never from the request files, so they hold only what the docs already show:
//! credentials appear as placeholders such as `<token>`, and path parameters stay as `{id}`.

use std::path::PathBuf;

use super::{AuthDoc, Endpoint, Kind, Payload};
use crate::codegen::{self, Language};
use crate::http::{ApiKeyLocation, Auth, Body, KeyValue, Part, Request};

/// The languages the docs show, with their labels, in order.
pub const LANGUAGES: [(Language, &str); 3] = [
    (Language::Curl, "cURL"),
    (Language::JavaScript, "JavaScript"),
    (Language::Python, "Python"),
];

/// The endpoint in each of [`LANGUAGES`]; empty for WebSocket and gRPC.
pub fn snippets(e: &Endpoint) -> Vec<(Language, String)> {
    match request(e) {
        Some(request) => LANGUAGES
            .iter()
            .map(|(language, _)| (*language, codegen::generate(&request, *language)))
            .collect(),
        None => Vec::new(),
    }
}

/// The endpoint as a request to send, with placeholders for credentials. `None` for WebSocket and gRPC.
pub fn request(e: &Endpoint) -> Option<Request> {
    if e.kind != Kind::Http {
        return None;
    }
    let mut url = format!("{}{}", e.server, e.path);
    for (i, q) in e.query.iter().enumerate() {
        url.push(if i == 0 { '?' } else { '&' });
        url.push_str(&q.name);
        if !q.example.is_empty() {
            url.push('=');
            url.push_str(&q.example);
        }
    }
    let mut headers: Vec<KeyValue> = e
        .headers
        .iter()
        .map(|h| {
            let value = if h.example.is_empty() {
                format!("<{}>", h.name)
            } else {
                h.example.clone()
            };
            KeyValue::new(&h.name, value)
        })
        .collect();
    let auth = match &e.auth {
        Some(AuthDoc::Bearer) => Auth::Bearer {
            token: "<token>".into(),
        },
        Some(AuthDoc::OAuth2 { .. }) => Auth::Bearer {
            token: "<access token>".into(),
        },
        Some(AuthDoc::ApiKey { name, in_query }) => Auth::ApiKey {
            key: name.clone(),
            value: "<api key>".into(),
            location: if *in_query {
                ApiKeyLocation::Query
            } else {
                ApiKeyLocation::Header
            },
        },
        Some(AuthDoc::Basic) => {
            // Written out, since encoding the placeholders would hide them.
            headers.push(KeyValue::new(
                "Authorization",
                "Basic <base64 of username:password>",
            ));
            Auth::None
        }
        _ => Auth::None,
    };
    Some(Request {
        method: e.method.clone(),
        url,
        headers,
        body: e.body.as_ref().map(body).unwrap_or_default(),
        auth,
        ..Request::default()
    })
}

fn body(payload: &Payload) -> Body {
    let ct = payload.content_type.as_str();
    if ct == "application/x-www-form-urlencoded" {
        Body::FormUrlEncoded {
            fields: payload
                .fields
                .iter()
                .map(|f| KeyValue::new(&f.name, &f.value))
                .collect(),
        }
    } else if ct == "multipart/form-data" {
        Body::Multipart {
            parts: payload
                .fields
                .iter()
                .map(|f| Part {
                    name: f.name.clone(),
                    value: if f.file {
                        format!("path/to/{}", f.name)
                    } else {
                        f.value.clone()
                    },
                    file: f.file,
                    ..Part::default()
                })
                .collect(),
        }
    } else if payload.example == "(a file)" {
        Body::File {
            path: PathBuf::from("path/to/file"),
            content_type: Some(payload.content_type.clone()),
        }
    } else {
        Body::Raw {
            content: payload.example.clone(),
            content_type: payload.content_type.clone(),
        }
    }
}
