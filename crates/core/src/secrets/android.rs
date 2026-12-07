//! Secrets on Android, which has no keychain the `keyring` crate can use: each value is encrypted with an AES-256-GCM
//! key that lives in the Android Keystore (in the phone's secure hardware where it has some, and never readable by
//! the app itself, only usable), and the encrypted values are kept in `secrets.json` in the app's private data folder.
//!
//! A backup restored to another phone brings `secrets.json` but not the key, so its values can't be decrypted there;
//! they read as missing and are set again.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use jni::JNIEnv;
use jni::objects::{JByteArray, JObject, JValue};

use crate::android::with_env;

/// The key's name in the Android Keystore.
const ALIAS: &str = "tuma-secrets";
/// `Cipher.ENCRYPT_MODE` and `Cipher.DECRYPT_MODE`.
const ENCRYPT: i32 = 1;
const DECRYPT: i32 = 2;
/// `KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT`.
const PURPOSES: i32 = 1 | 2;

/// What a failure is reported as.
const KEYSTORE: &str = "the Android Keystore refused";
/// One reader or writer of `secrets.json` at a time.
static FILE: Mutex<()> = Mutex::new(());

fn path() -> Result<PathBuf, String> {
    crate::history::data_dir()
        .map(|d| d.join("secrets.json"))
        .ok_or_else(|| "the app has no data folder for secrets".to_string())
}

/// Key name → base64 of the 12-byte IV followed by the ciphertext and tag.
fn load() -> Result<BTreeMap<String, String>, String> {
    match std::fs::read_to_string(path()?) {
        Ok(text) => {
            serde_json::from_str(&text).map_err(|e| format!("the secrets file is damaged: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("could not read the secrets: {e}")),
    }
}

fn store(entries: &BTreeMap<String, String>) -> Result<(), String> {
    let path = path()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("could not save the secret: {e}"))?;
    }
    // Written beside it and renamed over it, so a crash mid-write can't lose the other secrets.
    let partial = path.with_extension("json.partial");
    let text = serde_json::to_string_pretty(entries).unwrap_or_default();
    std::fs::write(&partial, text).map_err(|e| format!("could not save the secret: {e}"))?;
    std::fs::rename(&partial, &path).map_err(|e| format!("could not save the secret: {e}"))
}

pub fn get(key: &str) -> Result<Option<String>, String> {
    let _lock = FILE.lock().unwrap();
    let Some(sealed) = load()?.remove(key) else {
        return Ok(None);
    };
    let bytes = STANDARD
        .decode(sealed)
        .map_err(|_| "a stored secret is damaged".to_string())?;
    if bytes.len() < 12 {
        return Err("a stored secret is damaged".into());
    }
    let (iv, ciphertext) = bytes.split_at(12);
    match with_env(KEYSTORE, |env| decrypt(env, iv, ciphertext)) {
        Ok(plain) => String::from_utf8(plain)
            .map(Some)
            .map_err(|_| "a stored secret is damaged".to_string()),
        // Not this phone's key (a restored backup), or the key was removed: as good as missing.
        Err(_) => Ok(None),
    }
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    let _lock = FILE.lock().unwrap();
    let (iv, ciphertext) = with_env(KEYSTORE, |env| encrypt(env, value.as_bytes()))?;
    let mut entries = load()?;
    entries.insert(key.to_string(), STANDARD.encode([iv, ciphertext].concat()));
    store(&entries)
}

pub fn delete(key: &str) -> Result<(), String> {
    let _lock = FILE.lock().unwrap();
    let mut entries = load()?;
    if entries.remove(key).is_some() {
        store(&entries)?;
    }
    Ok(())
}

/// The Keystore's key, made the first time.
fn secret_key<'local>(env: &mut JNIEnv<'local>) -> jni::errors::Result<JObject<'local>> {
    let provider = env.new_string("AndroidKeyStore")?;
    let alias = env.new_string(ALIAS)?;
    let keystore = env
        .call_static_method(
            "java/security/KeyStore",
            "getInstance",
            "(Ljava/lang/String;)Ljava/security/KeyStore;",
            &[JValue::Object(&provider)],
        )?
        .l()?;
    env.call_method(
        &keystore,
        "load",
        "(Ljava/security/KeyStore$LoadStoreParameter;)V",
        &[JValue::Object(&JObject::null())],
    )?;
    let existing = env
        .call_method(
            &keystore,
            "getKey",
            "(Ljava/lang/String;[C)Ljava/security/Key;",
            &[JValue::Object(&alias), JValue::Object(&JObject::null())],
        )?
        .l()?;
    if !existing.is_null() {
        return Ok(existing);
    }

    const BUILDER: &str = "android/security/keystore/KeyGenParameterSpec$Builder";
    const RETURNS_BUILDER: &str = "Landroid/security/keystore/KeyGenParameterSpec$Builder;";
    let builder = env.new_object(
        BUILDER,
        "(Ljava/lang/String;I)V",
        &[JValue::Object(&alias), JValue::Int(PURPOSES)],
    )?;
    let gcm = env.new_string("GCM")?;
    let modes = env.new_object_array(1, "java/lang/String", &gcm)?;
    env.call_method(
        &builder,
        "setBlockModes",
        format!("([Ljava/lang/String;){RETURNS_BUILDER}"),
        &[JValue::Object(&modes)],
    )?;
    let none = env.new_string("NoPadding")?;
    let paddings = env.new_object_array(1, "java/lang/String", &none)?;
    env.call_method(
        &builder,
        "setEncryptionPaddings",
        format!("([Ljava/lang/String;){RETURNS_BUILDER}"),
        &[JValue::Object(&paddings)],
    )?;
    env.call_method(
        &builder,
        "setKeySize",
        format!("(I){RETURNS_BUILDER}"),
        &[JValue::Int(256)],
    )?;
    let spec = env
        .call_method(
            &builder,
            "build",
            "()Landroid/security/keystore/KeyGenParameterSpec;",
            &[],
        )?
        .l()?;

    let aes = env.new_string("AES")?;
    let generator = env
        .call_static_method(
            "javax/crypto/KeyGenerator",
            "getInstance",
            "(Ljava/lang/String;Ljava/lang/String;)Ljavax/crypto/KeyGenerator;",
            &[JValue::Object(&aes), JValue::Object(&provider)],
        )?
        .l()?;
    env.call_method(
        &generator,
        "init",
        "(Ljava/security/spec/AlgorithmParameterSpec;)V",
        &[JValue::Object(&spec)],
    )?;
    env.call_method(&generator, "generateKey", "()Ljavax/crypto/SecretKey;", &[])?
        .l()
}

fn cipher<'local>(env: &mut JNIEnv<'local>) -> jni::errors::Result<JObject<'local>> {
    let transformation = env.new_string("AES/GCM/NoPadding")?;
    env.call_static_method(
        "javax/crypto/Cipher",
        "getInstance",
        "(Ljava/lang/String;)Ljavax/crypto/Cipher;",
        &[JValue::Object(&transformation)],
    )?
    .l()
}

fn do_final(env: &mut JNIEnv, cipher: &JObject, input: &[u8]) -> jni::errors::Result<Vec<u8>> {
    let input = env.byte_array_from_slice(input)?;
    let output = env
        .call_method(cipher, "doFinal", "([B)[B", &[JValue::Object(&input)])?
        .l()?;
    env.convert_byte_array(JByteArray::from(output))
}

/// The IV the Keystore chose (it doesn't let callers choose one) and the ciphertext with its tag.
fn encrypt(env: &mut JNIEnv, plain: &[u8]) -> jni::errors::Result<(Vec<u8>, Vec<u8>)> {
    let key = secret_key(env)?;
    let cipher = cipher(env)?;
    env.call_method(
        &cipher,
        "init",
        "(ILjava/security/Key;)V",
        &[JValue::Int(ENCRYPT), JValue::Object(&key)],
    )?;
    let iv = env.call_method(&cipher, "getIV", "()[B", &[])?.l()?;
    let iv = env.convert_byte_array(JByteArray::from(iv))?;
    let sealed = do_final(env, &cipher, plain)?;
    Ok((iv, sealed))
}

fn decrypt(env: &mut JNIEnv, iv: &[u8], sealed: &[u8]) -> jni::errors::Result<Vec<u8>> {
    let key = secret_key(env)?;
    let cipher = cipher(env)?;
    let iv = env.byte_array_from_slice(iv)?;
    let spec = env.new_object(
        "javax/crypto/spec/GCMParameterSpec",
        "(I[B)V",
        &[JValue::Int(128), JValue::Object(&iv)],
    )?;
    env.call_method(
        &cipher,
        "init",
        "(ILjava/security/Key;Ljava/security/spec/AlgorithmParameterSpec;)V",
        &[
            JValue::Int(DECRYPT),
            JValue::Object(&key),
            JValue::Object(&spec),
        ],
    )?;
    do_final(env, &cipher, sealed)
}
