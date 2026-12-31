package com.omni.browser.mobile

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.SideEffect
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.MainScreen
import com.omni.browser.mobile.ui.theme.OmniTheme
import com.omni.browser.mobile.ui.theme.resolveOmniPalette

class MainActivity : FragmentActivity() {
    private val store: BrowserStore by viewModels()
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback?.onReceiveValue(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleIntentUrl(intent)

        setContent {
            val palette = resolveOmniPalette(
                preference = store.state.themePreference,
                isPrivateMode = store.isPrivateMode,
                systemDark = isSystemInDarkTheme(),
            )
            SideEffect {
                val barStyle = if (palette.isDark) {
                    SystemBarStyle.dark(Color.TRANSPARENT)
                } else {
                    SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                }
                enableEdgeToEdge(statusBarStyle = barStyle, navigationBarStyle = barStyle)
            }

            OmniTheme(
                themePreference = store.state.themePreference,
                appLanguage = store.state.appLanguage,
                isPrivateMode = store.isPrivateMode,
            ) {
                MainScreen(
                    store = store,
                    onFileChooser = { callback, params -> launchFileChooser(callback, params) },
                    onRequestBiometricUnlock = { onSuccess -> authenticateBiometric(onSuccess) },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntentUrl(intent)
    }

    private fun handleIntentUrl(intent: Intent?) {
        if (intent == null) return
        val url = when (intent.action) {
            Intent.ACTION_VIEW -> intent.dataString
            Intent.ACTION_SEND -> extractUrl(intent.getStringExtra(Intent.EXTRA_TEXT))
            else -> null
        } ?: return
        if (url.startsWith("http://") || url.startsWith("https://")) {
            store.newTab(url, false)
        }
    }

    private fun extractUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val m = Regex("https?://\\S+").find(raw)
        return m?.value?.trimEnd('.', ',', ';', ')')
    }

    private fun launchFileChooser(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams,
    ): Boolean {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = callback
        return try {
            fileChooserLauncher.launch(params.createIntent())
            true
        } catch (_: Exception) {
            filePathCallback?.onReceiveValue(null)
            filePathCallback = null
            store.toast("Could not open file picker.")
            false
        }
    }

    private fun authenticateBiometric(onSuccess: () -> Unit) {
        val bm = BiometricManager.from(this)
        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        if (bm.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            onSuccess()
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    onSuccess()
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock Omni Vault")
            .setSubtitle("Authenticate to view E2EE synced passwords")
            .setAllowedAuthenticators(authenticators)
            .build()
        prompt.authenticate(info)
    }
}
