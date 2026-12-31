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
import com.omni.browser.mobile.core.AppLanguage
import com.omni.browser.mobile.core.ThemePreference
import com.omni.browser.mobile.ui.i18n.LocalOmniStrings
import com.omni.browser.mobile.ui.i18n.OmniI18n
import kotlin.math.abs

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
    bg = Color(0xFF0B0B0F),
    surface = Color(0xFF13131A),
    surfaceElevated = Color(0xFF1C1C26),
    card = Color(0xFF171720),
    border = Color(0xFF282836),
    ink = Color(0xFFF4F3EE),
    inkMuted = Color(0xFF9796A0),
    accent = Color(0xFFE5C84B),
    accentInk = Color(0xFF12110E),
    shield = Color(0xFFE5C84B),
    success = Color(0xFF34D399),
    danger = Color(0xFFF87171),
    isDark = true,
)

val OmniLightPalette = OmniPalette(
    bg = Color(0xFFF7F6F2),
    surface = Color(0xFFEFECE4),
    surfaceElevated = Color(0xFFE5E2D8),
    card = Color(0xFFFFFFFF),
    border = Color(0xFFDFDDD4),
    ink = Color(0xFF161614),
    inkMuted = Color(0xFF66645D),
    accent = Color(0xFF8C7300),
    accentInk = Color(0xFFFFFFFF),
    shield = Color(0xFF8C7300),
    success = Color(0xFF15803D),
    danger = Color(0xFFDC2626),
    isDark = false,
)

val OmniPrivatePalette = OmniPalette(
    bg = Color(0xFF100A1A),
    surface = Color(0xFF181028),
    surfaceElevated = Color(0xFF23183A),
    card = Color(0xFF1C1230),
    border = Color(0xFF352454),
    ink = Color(0xFFF5F3FF),
    inkMuted = Color(0xFFB2A4CE),
    accent = Color(0xFFB794F6),
    accentInk = Color(0xFF100A1A),
    shield = Color(0xFFB794F6),
    success = Color(0xFF34D399),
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

private val SPACE_WASH_COLORS = listOf(
    Color(0xFF232010), // Warm Brass tint
    Color(0xFF101D29), // Slate Blue tint
    Color(0xFF11221B), // Forest tint
    Color(0xFF25161B), // Plum tint
)

fun spaceAmbientTint(spaceId: String, isPrivateMode: Boolean, isDark: Boolean): Color {
    if (isPrivateMode) return Color(0xFF261642)
    if (!isDark) return when {
        spaceId == "personal" -> Color(0xFFECE6C8)
        spaceId == "work" -> Color(0xFFDCE5EE)
        else -> Color(0xFFE7E2D4)
    }
    return when (spaceId) {
        "personal" -> Color(0xFF201D12)
        "work" -> Color(0xFF121C26)
        else -> SPACE_WASH_COLORS[abs(spaceId.hashCode()) % SPACE_WASH_COLORS.size]
    }
}

@Composable
fun OmniTheme(
    themePreference: ThemePreference,
    appLanguage: AppLanguage = AppLanguage.AUTO,
    isPrivateMode: Boolean,
    content: @Composable () -> Unit,
) {
    val palette = resolveOmniPalette(
        preference = themePreference,
        isPrivateMode = isPrivateMode,
        systemDark = isSystemInDarkTheme(),
    )
    val strings = OmniI18n.resolve(appLanguage)

    val colorScheme = if (palette.isDark) {
        darkColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentInk,
            secondary = palette.accent,
            onSecondary = palette.accentInk,
            background = palette.bg,
            onBackground = palette.ink,
            surface = palette.surface,
            onSurface = palette.ink,
            surfaceVariant = palette.surfaceElevated,
            onSurfaceVariant = palette.inkMuted,
            outline = palette.border,
            error = palette.danger,
            onError = Color(0xFF12110E),
        )
    } else {
        lightColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentInk,
            secondary = palette.accent,
            onSecondary = palette.accentInk,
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

    CompositionLocalProvider(
        LocalOmniPalette provides palette,
        LocalOmniStrings provides strings,
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content,
        )
    }
}
