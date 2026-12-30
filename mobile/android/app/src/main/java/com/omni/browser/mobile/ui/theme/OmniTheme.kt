package com.omni.browser.mobile.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import com.omni.browser.mobile.core.ThemePreference

@Immutable
data class OmniPalette(
    val bg: Color,
    val surface: Color,
    val surfaceElevated: Color,
    val card: Color,
    val border: Color,
    val ink: Color,
    val inkMuted: Color,
    val accent: Color,
    val accentInk: Color,
    val shield: Color,
    val success: Color,
    val danger: Color,
    val isDark: Boolean,
)

val OmniDarkPalette = OmniPalette(
    bg = Color(0xFF0E0E11),
    surface = Color(0xFF16161B),
    surfaceElevated = Color(0xFF1F1F27),
    card = Color(0xFF191920),
    border = Color(0xFF2B2B35),
    ink = Color(0xFFF4F3EE),
    inkMuted = Color(0xFF9D9C95),
    accent = Color(0xFFD4C424),
    accentInk = Color(0xFF141311),
    shield = Color(0xFFF97316),
    success = Color(0xFF4ADE80),
    danger = Color(0xFFF87171),
    isDark = true,
)

val OmniLightPalette = OmniPalette(
    bg = Color(0xFFF2F1EC),
    surface = Color(0xFFE7E6DF),
    surfaceElevated = Color(0xFFDCDCD4),
    card = Color(0xFFFFFFFF),
    border = Color(0xFFCFCFC6),
    ink = Color(0xFF181715),
    inkMuted = Color(0xFF56554E),
    accent = Color(0xFF685F00),
    accentInk = Color(0xFFFFFFFF),
    shield = Color(0xFFD97706),
    success = Color(0xFF16A34A),
    danger = Color(0xFFDC2626),
    isDark = false,
)

val OmniPrivatePalette = OmniPalette(
    bg = Color(0xFF110B1B),
    surface = Color(0xFF1B122B),
    surfaceElevated = Color(0xFF25193B),
    card = Color(0xFF1D132E),
    border = Color(0xFF382557),
    ink = Color(0xFFF5F3FF),
    inkMuted = Color(0xFFB5A8CF),
    accent = Color(0xFFA78BFA),
    accentInk = Color(0xFF110B1B),
    shield = Color(0xFFC084FC),
    success = Color(0xFF4ADE80),
    danger = Color(0xFFFB7185),
    isDark = true,
)

val LocalOmniPalette = staticCompositionLocalOf { OmniDarkPalette }

object OmniTheme {
    val palette: OmniPalette
        @Composable
        get() = LocalOmniPalette.current
}

fun resolveOmniPalette(
    preference: ThemePreference,
    isPrivateMode: Boolean,
    systemDark: Boolean,
): OmniPalette = when {
    isPrivateMode -> OmniPrivatePalette
    preference == ThemePreference.LIGHT -> OmniLightPalette
    preference == ThemePreference.DARK -> OmniDarkPalette
    systemDark -> OmniDarkPalette
    else -> OmniLightPalette
}

@Composable
fun OmniTheme(
    themePreference: ThemePreference,
    isPrivateMode: Boolean,
    content: @Composable () -> Unit,
) {
    val palette = resolveOmniPalette(
        preference = themePreference,
        isPrivateMode = isPrivateMode,
        systemDark = isSystemInDarkTheme(),
    )

    val colorScheme = if (palette.isDark) {
        darkColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentInk,
            secondary = palette.shield,
            onSecondary = Color(0xFF141311),
            background = palette.bg,
            onBackground = palette.ink,
            surface = palette.surface,
            onSurface = palette.ink,
            surfaceVariant = palette.surfaceElevated,
            onSurfaceVariant = palette.inkMuted,
            outline = palette.border,
            error = palette.danger,
            onError = Color(0xFF141311),
        )
    } else {
        lightColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentInk,
            secondary = palette.shield,
            onSecondary = Color.White,
            background = palette.bg,
            onBackground = palette.ink,
            surface = palette.surface,
            onSurface = palette.ink,
            surfaceVariant = palette.surfaceElevated,
            onSurfaceVariant = palette.inkMuted,
            outline = palette.border,
            error = palette.danger,
            onError = Color.White,
        )
    }

    CompositionLocalProvider(LocalOmniPalette provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content,
        )
    }
}
