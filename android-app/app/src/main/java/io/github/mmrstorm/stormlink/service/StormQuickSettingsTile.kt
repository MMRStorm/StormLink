package io.github.mmrstorm.stormlink.service

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import io.github.mmrstorm.stormlink.ui.MainActivity

class StormQuickSettingsTile : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        updateTile()
    }

    override fun onClick() {
        super.onClick()
        val current = BridgeForegroundService.status.value
        if (current.active) {
            val stopIntent = Intent(this, BridgeForegroundService::class.java)
                .setAction(BridgeForegroundService.ACTION_STOP)
            startService(stopIntent)
        } else {
            val startIntent = Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(MainActivity.EXTRA_AUTO_START_AUDIO, true)
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val pi = android.app.PendingIntent.getActivity(
                    this,
                    42,
                    startIntent,
                    android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
                )
                startActivityAndCollapse(pi)
            } else {
                @Suppress("DEPRECATION")
                startActivityAndCollapse(startIntent)
            }
        }
        updateTile()
    }

    private fun updateTile() {
        val tile = qsTile ?: return
        val st = BridgeForegroundService.status.value
        tile.state = if (st.connected || st.active) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.subtitle = if (st.active) st.phase else "Déconnecté"
        tile.updateTile()
    }

    companion object {
        fun requestRefresh(context: Context) {
            try {
                requestListeningState(
                    context.applicationContext,
                    ComponentName(context.applicationContext, StormQuickSettingsTile::class.java)
                )
            } catch (_: Throwable) {
            }
        }
    }
}
