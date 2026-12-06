package dev.tuma.app

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Drawn edge to edge, the window no longer shrinks for the keyboard (adjustResize is ignored from Android 15), so
    // the web view would stay full height with the keyboard over its bottom: dialogs' buttons and the field being
    // typed in end up under it. Padding the content by the keyboard's height gives the page the room that is left.
    // The system bars are left to the page, which keeps clear of them with env(safe-area-inset-*).
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
      // With the keyboard up, the page's own bottom inset (the navigation bar) is behind the keyboard: pad by the rest.
      view.setPadding(0, 0, 0, if (keyboard > 0) keyboard - bars else 0)
      insets
    }
  }
}
