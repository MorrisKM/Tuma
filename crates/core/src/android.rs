//! Calls into Android's Java APIs, for what Rust has no way to do there: the Keystore (secrets/android.rs) and
//! opening a URL in the browser.

use jni::objects::JObject;
use jni::{AttachGuard, JNIEnv, JavaVM};

/// Runs `f` with a JNI environment on this thread. `doing` names the work for the error message, such as
/// "the Android Keystore refused".
pub(crate) fn with_env<T>(
    doing: &str,
    f: impl FnOnce(&mut JNIEnv) -> jni::errors::Result<T>,
) -> Result<T, String> {
    let context = ndk_context::android_context();
    let vm =
        unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(|e| format!("no Java VM: {e}"))?;
    let mut env: AttachGuard = vm
        .attach_current_thread()
        .map_err(|e| format!("{doing}: {e}"))?;
    let result = env.with_local_frame(32, |env| f(env));
    result.map_err(|e| {
        let detail = exception_message(&mut env).unwrap_or_else(|| e.to_string());
        format!("{doing}: {detail}")
    })
}

/// The pending Java exception's text, clearing it.
fn exception_message(env: &mut JNIEnv) -> Option<String> {
    if !env.exception_check().unwrap_or(false) {
        return None;
    }
    let exception = env.exception_occurred().ok()?;
    env.exception_clear().ok()?;
    let text = env
        .call_method(&exception, "toString", "()Ljava/lang/String;", &[])
        .and_then(|v| v.l())
        .ok()?;
    env.get_string(&text.into()).ok().map(Into::into)
}

/// Opens `url` with the app the phone uses for it, the browser for a web page: `Intent.ACTION_VIEW`.
pub(crate) fn open_url(url: &str) -> Result<(), String> {
    with_env("could not open the browser", |env| {
        // The app's Context, held by the Android glue for the app's lifetime: borrowed here, not released.
        let context = unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) };
        let url = env.new_string(url)?;
        let uri = env
            .call_static_method(
                "android/net/Uri",
                "parse",
                "(Ljava/lang/String;)Landroid/net/Uri;",
                &[(&url).into()],
            )?
            .l()?;
        let action = env.new_string("android.intent.action.VIEW")?;
        let intent = env.new_object(
            "android/content/Intent",
            "(Ljava/lang/String;Landroid/net/Uri;)V",
            &[(&action).into(), (&uri).into()],
        )?;
        // `Intent.FLAG_ACTIVITY_NEW_TASK`: the Context need not be an Activity.
        env.call_method(
            &intent,
            "addFlags",
            "(I)Landroid/content/Intent;",
            &[0x1000_0000_i32.into()],
        )?;
        env.call_method(
            &context,
            "startActivity",
            "(Landroid/content/Intent;)V",
            &[(&intent).into()],
        )?;
        Ok(())
    })
}
