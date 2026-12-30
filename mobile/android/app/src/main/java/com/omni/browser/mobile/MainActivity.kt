package com.omni.browser.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.omni.browser.mobile.core.BrowserStore
import com.omni.browser.mobile.ui.MainScreen

class MainActivity : FragmentActivity() {
    private val store: BrowserStore by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleIntentUrl(intent)

        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                MainScreen(
                    store = store,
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
        val data = intent?.dataString ?: return
        if (data.startsWith("http://") || data.startsWith("https://")) {
            store.newTab(data, false)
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
