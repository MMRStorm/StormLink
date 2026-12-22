package io.github.mmrstorm.stormlink.media

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.media.session.MediaSession
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationManagerCompat
import java.lang.ref.WeakReference

data class FallbackMediaNotification(
    val packageName: String,
    val title: String,
    val artist: String,
    val token: MediaSession.Token?
)

class StormNotificationListenerService : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        instanceRef = WeakReference(this)
    }

    override fun onListenerDisconnected() {
        if (instanceRef?.get() === this) {
            instanceRef = null
        }
        super.onListenerDisconnected()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        super.onNotificationPosted(sbn)
        if (sbn != null && sbn.notification.extras.containsKey(Notification.EXTRA_MEDIA_SESSION)) {
            onMediaNotificationChanged?.invoke()
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        super.onNotificationRemoved(sbn)
        if (sbn != null && sbn.notification.extras.containsKey(Notification.EXTRA_MEDIA_SESSION)) {
            onMediaNotificationChanged?.invoke()
        }
    }

    companion object {
        @Volatile
        private var instanceRef: WeakReference<StormNotificationListenerService>? = null

        @Volatile
        var onMediaNotificationChanged: (() -> Unit)? = null

        fun componentName(context: Context): ComponentName =
            ComponentName(context.applicationContext, StormNotificationListenerService::class.java)

        fun isEnabled(context: Context): Boolean {
            return try {
                NotificationManagerCompat.getEnabledListenerPackages(context.applicationContext)
                    .contains(context.packageName)
            } catch (_: Throwable) {
                false
            }
        }

        fun findActiveMediaFallback(isPreferredPackage: (String) -> Boolean): FallbackMediaNotification? {
            val svc = instanceRef?.get() ?: return null
            val notifications = try {
                svc.activeNotifications ?: return null
            } catch (_: Throwable) {
                return null
            }

            val mediaNotifs = notifications.filter { sbn ->
                val extras = sbn.notification.extras
                extras.containsKey(Notification.EXTRA_MEDIA_SESSION) ||
                    sbn.notification.category == Notification.CATEGORY_TRANSPORT
            }
            if (mediaNotifs.isEmpty()) return null

            val chosen = mediaNotifs.firstOrNull { isPreferredPackage(it.packageName) }
                ?: mediaNotifs.first()

            val extras = chosen.notification.extras
            val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
            val artist = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
                ?: extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim()
                ?: ""

            @Suppress("DEPRECATION")
            val token: MediaSession.Token? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                extras.getParcelable(Notification.EXTRA_MEDIA_SESSION, MediaSession.Token::class.java)
            } else {
                extras.getParcelable(Notification.EXTRA_MEDIA_SESSION)
            }

            return FallbackMediaNotification(
                packageName = chosen.packageName,
                title = title,
                artist = artist,
                token = token
            )
        }
    }
}
