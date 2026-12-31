package com.omni.browser.mobile.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omni.browser.mobile.core.FaviconCache
import com.omni.browser.mobile.ui.theme.OmniTheme

@Composable
fun FaviconBadge(
    url: String,
    label: String,
    faviconCache: FaviconCache,
    isPrivateMode: Boolean,
    size: Dp = 28.dp,
    cornerRadius: Dp = 8.dp,
    directBitmap: Bitmap? = null,
    modifier: Modifier = Modifier,
) {
    val p = OmniTheme.palette
    val host = remember(url) { FaviconCache.normalizeHost(url) }
    val cachedBitmap = directBitmap ?: if (host.isNotBlank()) faviconCache.icons[host] else null

    LaunchedEffect(host, isPrivateMode) {
        if (!isPrivateMode && host.isNotBlank() && directBitmap == null) {
            faviconCache.ensureLoaded(url, false)
        }
    }

    val shape = RoundedCornerShape(cornerRadius)
    if (cachedBitmap != null) {
        Box(
            modifier = modifier
                .size(size)
                .clip(shape)
                .background(if (p.isDark) Color(0xFF1F1F2B) else Color.White)
                .border(0.5.dp, p.border, shape),
            contentAlignment = Alignment.Center,
        ) {
            Image(
                bitmap = cachedBitmap.asImageBitmap(),
                contentDescription = label,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
    } else {
        val tint = FaviconCache.brandColorForHost(url.ifBlank { label })
        val initial = label.trim().ifBlank { host }.firstOrNull()?.uppercaseChar()?.toString() ?: "O"
        val fontSize = (size.value * 0.44f).coerceIn(10f, 20f).sp
        Box(
            modifier = modifier
                .size(size)
                .clip(shape)
                .background(tint),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = initial,
                color = Color.White,
                fontSize = fontSize,
                fontWeight = FontWeight.Bold,
            )
        }
    }
}
