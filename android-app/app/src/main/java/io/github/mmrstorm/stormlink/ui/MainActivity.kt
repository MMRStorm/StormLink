package io.github.mmrstorm.stormlink.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.google.android.material.card.MaterialCardView
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.textfield.TextInputEditText
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import io.github.mmrstorm.stormlink.BuildConfig
import io.github.mmrstorm.stormlink.R
import io.github.mmrstorm.stormlink.config.BridgePrefs
import io.github.mmrstorm.stormlink.media.StormNotificationListenerService
import io.github.mmrstorm.stormlink.service.BridgeForegroundService
import io.github.mmrstorm.stormlink.updater.AppUpdater
import io.github.mmrstorm.stormlink.updater.UpdateInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var prefs: BridgePrefs

    private lateinit var txtStatus: TextView
    private lateinit var txtDetail: TextView
    private lateinit var txtVerifyCode: TextView
    private lateinit var txtNowPlaying: TextView
    private lateinit var btnNotifAccess: MaterialButton
    private lateinit var btnConnectAudio: MaterialButton
    private lateinit var btnConnectPcToPhone: MaterialButton
    private lateinit var btnConnectControlOnly: MaterialButton
    private lateinit var btnDisconnect: MaterialButton
    private lateinit var btnScanQr: MaterialButton
    private lateinit var seekPcBuffer: SeekBar
    private lateinit var txtPcBufferValue: TextView
    private lateinit var editSignalUrl: TextInputEditText
    private lateinit var editSignalSecret: TextInputEditText
    private lateinit var radioConnectionMode: RadioGroup
    private lateinit var editTurnUrl: TextInputEditText
    private lateinit var editTurnUser: TextInputEditText
    private lateinit var editTurnPass: TextInputEditText
    private lateinit var switchOpus: MaterialSwitch
    private lateinit var switchAutoMuteHeadset: MaterialSwitch
    private lateinit var switchAllPlayers: MaterialSwitch
    private lateinit var btnSaveSettings: MaterialButton

    private lateinit var cardUpdateBanner: MaterialCardView
    private lateinit var txtUpdateBanner: TextView
    private lateinit var btnInstallUpdate: MaterialButton
    private lateinit var txtAppVersion: TextView
    private lateinit var txtAppMeta: TextView
    private lateinit var btnCheckUpdates: MaterialButton
    private lateinit var txtUpdateStatus: TextView

    private var pendingUpdate: UpdateInfo? = null
    private var isDownloadingUpdate = false

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val raw = result.contents ?: return@registerForActivityResult
        try {
            val json = JSONObject(raw)
            val url = json.optString("u", "")
            val secret = json.optString("s", "")
            if (secret.isBlank()) {
                Toast.makeText(this, "QR Code invalide (secret manquant).", Toast.LENGTH_LONG).show()
                return@registerForActivityResult
            }
            if (url.isNotBlank()) {
                editSignalUrl.setText(url)
                prefs.signalUrl = url
            }
            editSignalSecret.setText(secret)
            prefs.signalSecret = secret
            val tu = json.optString("tu", "")
            val tn = json.optString("tn", "")
            val tp = json.optString("tp", "")
            editTurnUrl.setText(tu)
            editTurnUser.setText(tn)
            editTurnPass.setText(tp)
            prefs.turnUrl = tu
            prefs.turnUser = tn
            prefs.turnPass = tp
            Toast.makeText(this, "Configuration importée depuis le QR Code !", Toast.LENGTH_SHORT).show()
        } catch (_: Throwable) {
            Toast.makeText(this, "QR Code non reconnu.", Toast.LENGTH_LONG).show()
        }
    }

    private val mediaProjectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            startBridgeService(mode = "audio_and_control", projCode = result.resultCode, projData = result.data)
        } else {
            Toast.makeText(this, "Capture audio annulée.", Toast.LENGTH_SHORT).show()
        }
    }

    private val audioPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        if (grants[Manifest.permission.RECORD_AUDIO] == true) {
            requestMediaProjection()
        } else {
            Toast.makeText(this, "Permission audio requise pour streamer le son du téléphone.", Toast.LENGTH_SHORT).show()
        }
    }

    private val cameraPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            launchQrScanner()
        } else {
            Toast.makeText(this, "Permission caméra requise pour scanner le QR Code.", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Proper edge-to-edge handling so title never overlaps status bar / clock
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(R.layout.activity_main)

        val rootScroll = findViewById<ScrollView>(R.id.rootScroll)
        val extraTopPx = (12 * resources.displayMetrics.density).toInt()
        val extraBotPx = (16 * resources.displayMetrics.density).toInt()
        ViewCompat.setOnApplyWindowInsetsListener(rootScroll) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            view.setPadding(bars.left, bars.top + extraTopPx, bars.right, bars.bottom + extraBotPx)
            insets
        }

        prefs = BridgePrefs(this)

        txtStatus = findViewById(R.id.txtStatus)
        txtDetail = findViewById(R.id.txtDetail)
        txtVerifyCode = findViewById(R.id.txtVerifyCode)
        txtNowPlaying = findViewById(R.id.txtNowPlaying)
        btnNotifAccess = findViewById(R.id.btnNotifAccess)
        btnConnectAudio = findViewById(R.id.btnConnectAudio)
        btnConnectPcToPhone = findViewById(R.id.btnConnectPcToPhone)
        btnConnectControlOnly = findViewById(R.id.btnConnectControlOnly)
        btnDisconnect = findViewById(R.id.btnDisconnect)
        btnScanQr = findViewById(R.id.btnScanQr)
        seekPcBuffer = findViewById(R.id.seekPcBuffer)
        txtPcBufferValue = findViewById(R.id.txtPcBufferValue)
        editSignalUrl = findViewById(R.id.editSignalUrl)
        editSignalSecret = findViewById(R.id.editSignalSecret)
        radioConnectionMode = findViewById(R.id.radioConnectionMode)
        editTurnUrl = findViewById(R.id.editTurnUrl)
        editTurnUser = findViewById(R.id.editTurnUser)
        editTurnPass = findViewById(R.id.editTurnPass)
        switchOpus = findViewById(R.id.switchOpus)
        switchAutoMuteHeadset = findViewById(R.id.switchAutoMuteHeadset)
        switchAllPlayers = findViewById(R.id.switchAllPlayers)
        btnSaveSettings = findViewById(R.id.btnSaveSettings)

        cardUpdateBanner = findViewById(R.id.cardUpdateBanner)
        txtUpdateBanner = findViewById(R.id.txtUpdateBanner)
        btnInstallUpdate = findViewById(R.id.btnInstallUpdate)
        txtAppVersion = findViewById(R.id.txtAppVersion)
        txtAppMeta = findViewById(R.id.txtAppMeta)
        btnCheckUpdates = findViewById(R.id.btnCheckUpdates)
        txtUpdateStatus = findViewById(R.id.txtUpdateStatus)

        txtAppVersion.text = "StormLink v${BuildConfig.VERSION_NAME} (build ${BuildConfig.VERSION_CODE})"
        txtAppMeta.text = "Package : ${BuildConfig.APPLICATION_ID} • MMRStorm/StormLink"

        editSignalUrl.setText(prefs.signalUrl)
        editSignalSecret.setText(prefs.signalSecret)
        editTurnUrl.setText(prefs.turnUrl)
        editTurnUser.setText(prefs.turnUser)
        editTurnPass.setText(prefs.turnPass)
        switchOpus.isChecked = prefs.useOpusCodec
        switchAutoMuteHeadset.isChecked = prefs.autoMutePcOnHeadset
        switchAllPlayers.isChecked = prefs.includeAllPlayers
        radioConnectionMode.check(
            when (prefs.connectionMode) {
                "lan_only" -> R.id.radioModeLan
                "remote_only", "rpi_only" -> R.id.radioModeRemote
                else -> R.id.radioModeAuto
            }
        )

        val initBufMs = prefs.pcAudioBufferMs
        seekPcBuffer.progress = ((initBufMs - 60) / 20).coerceIn(0, 47)
        txtPcBufferValue.text = "$initBufMs ms"
        seekPcBuffer.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val ms = 60 + progress * 20
                txtPcBufferValue.text = "$ms ms"
                if (fromUser) {
                    prefs.pcAudioBufferMs = ms
                    if (BridgeForegroundService.status.value.active) {
                        val upd = Intent(this@MainActivity, BridgeForegroundService::class.java)
                            .setAction(BridgeForegroundService.ACTION_UPDATE_BUFFER)
                            .putExtra(BridgeForegroundService.EXTRA_BUFFER_MS, ms)
                        startService(upd)
                    }
                }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) = Unit
            override fun onStopTrackingTouch(seekBar: SeekBar?) = Unit
        })

        btnNotifAccess.setOnClickListener {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }

        btnScanQr.setOnClickListener {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                launchQrScanner()
            } else {
                cameraPermLauncher.launch(Manifest.permission.CAMERA)
            }
        }

        btnSaveSettings.setOnClickListener {
            saveInputs()
            Toast.makeText(this, "Configuration enregistrée.", Toast.LENGTH_SHORT).show()
        }

        btnConnectAudio.setOnClickListener { startAudioFlow() }

        btnConnectPcToPhone.setOnClickListener {
            saveInputs()
            if (!checkReady()) return@setOnClickListener
            startBridgeService(mode = "pc_to_phone", projCode = Activity.RESULT_CANCELED, projData = null)
        }

        btnConnectControlOnly.setOnClickListener {
            saveInputs()
            if (!checkReady()) return@setOnClickListener
            startBridgeService(mode = "control_only", projCode = Activity.RESULT_CANCELED, projData = null)
        }

        btnDisconnect.setOnClickListener {
            val stopIntent = Intent(this, BridgeForegroundService::class.java)
                .setAction(BridgeForegroundService.ACTION_STOP)
            startService(stopIntent)
        }

        btnCheckUpdates.setOnClickListener { checkForUpdates(silent = false) }
        btnInstallUpdate.setOnClickListener { downloadAndInstallPendingUpdate() }

        lifecycleScope.launch {
            BridgeForegroundService.status.collectLatest { st ->
                txtStatus.text = st.phase
                txtDetail.text = st.detail
                txtNowPlaying.text = st.nowPlaying
                if (!st.verifyCode.isNullOrBlank()) {
                    txtVerifyCode.text = st.verifyCode
                    txtVerifyCode.visibility = View.VISIBLE
                } else {
                    txtVerifyCode.visibility = View.GONE
                }
                btnDisconnect.visibility = if (st.active) View.VISIBLE else View.GONE
            }
        }

        checkForUpdates(silent = true)

        if (intent?.getBooleanExtra(EXTRA_AUTO_START_AUDIO, false) == true) {
            intent.removeExtra(EXTRA_AUTO_START_AUDIO)
            startAudioFlow()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(EXTRA_AUTO_START_AUDIO, false)) {
            startAudioFlow()
        }
    }

    override fun onResume() {
        super.onResume()
        val hasNotif = StormNotificationListenerService.isEnabled(this)
        btnNotifAccess.visibility = if (hasNotif) View.GONE else View.VISIBLE
    }

    private fun checkForUpdates(silent: Boolean) {
        if (!silent) {
            txtUpdateStatus.visibility = View.VISIBLE
            txtUpdateStatus.text = "Recherche d'une mise à jour sur GitHub…"
            btnCheckUpdates.isEnabled = false
        }
        lifecycleScope.launch {
            val info = withContext(Dispatchers.IO) { AppUpdater.checkLatestRelease() }
            btnCheckUpdates.isEnabled = true
            if (info != null) {
                pendingUpdate = info
                txtUpdateBanner.text = "Nouvelle version disponible : StormLink v${info.version}"
                btnInstallUpdate.text = "Télécharger & Installer v${info.version}"
                cardUpdateBanner.visibility = View.VISIBLE
                txtUpdateStatus.visibility = View.VISIBLE
                txtUpdateStatus.text = "Mise à jour v${info.version} prête."
            } else {
                cardUpdateBanner.visibility = View.GONE
                if (!silent) {
                    txtUpdateStatus.visibility = View.VISIBLE
                    txtUpdateStatus.text = "Tu es déjà sur la dernière version (v${BuildConfig.VERSION_NAME})."
                }
            }
        }
    }

    private fun downloadAndInstallPendingUpdate() {
        val info = pendingUpdate ?: return
        if (isDownloadingUpdate) return

        if (!AppUpdater.canInstallPackages(this)) {
            Toast.makeText(this, "Autorise l'installation depuis StormLink puis réessaie.", Toast.LENGTH_LONG).show()
            AppUpdater.openInstallPermissionSettings(this)
            return
        }

        isDownloadingUpdate = true
        btnInstallUpdate.isEnabled = false
        btnInstallUpdate.text = "Téléchargement… 0%"

        lifecycleScope.launch {
            val apk = withContext(Dispatchers.IO) {
                AppUpdater.downloadApk(applicationContext, info.downloadUrl) { pct ->
                    runOnUiThread {
                        btnInstallUpdate.text = "Téléchargement… $pct%"
                    }
                }
            }
            isDownloadingUpdate = false
            btnInstallUpdate.isEnabled = true
            if (apk != null) {
                btnInstallUpdate.text = "Installer v${info.version}"
                try {
                    AppUpdater.launchApkInstaller(this@MainActivity, apk)
                } catch (_: Throwable) {
                    Toast.makeText(this@MainActivity, "Impossible d'ouvrir l'installateur APK.", Toast.LENGTH_LONG).show()
                }
            } else {
                btnInstallUpdate.text = "Réessayer le téléchargement"
                Toast.makeText(this@MainActivity, "Échec du téléchargement de la mise à jour.", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun launchQrScanner() {
        val opts = ScanOptions().apply {
            setPrompt("Scanne le QR Code affiché dans StormLink PC")
            setBeepEnabled(false)
            setOrientationLocked(false)
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
        }
        qrLauncher.launch(opts)
    }

    private fun startAudioFlow() {
        saveInputs()
        if (!checkReady()) return
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            audioPermLauncher.launch(needed.toTypedArray())
        } else {
            requestMediaProjection()
        }
    }

    private fun requestMediaProjection() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        mediaProjectionLauncher.launch(mpm.createScreenCaptureIntent())
    }

    private fun startBridgeService(mode: String, projCode: Int, projData: Intent?) {
        val intent = Intent(this, BridgeForegroundService::class.java).apply {
            action = BridgeForegroundService.ACTION_START
            putExtra(BridgeForegroundService.EXTRA_MODE, mode)
            putExtra(BridgeForegroundService.EXTRA_WITH_AUDIO, mode == "audio_and_control")
            putExtra(BridgeForegroundService.EXTRA_PROJ_CODE, projCode)
            if (projData != null) {
                putExtra(BridgeForegroundService.EXTRA_PROJ_DATA, projData)
            }
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun saveInputs() {
        prefs.signalUrl = editSignalUrl.text?.toString().orEmpty()
        prefs.signalSecret = editSignalSecret.text?.toString().orEmpty()
        prefs.turnUrl = editTurnUrl.text?.toString().orEmpty()
        prefs.turnUser = editTurnUser.text?.toString().orEmpty()
        prefs.turnPass = editTurnPass.text?.toString().orEmpty()
        prefs.useOpusCodec = switchOpus.isChecked
        prefs.autoMutePcOnHeadset = switchAutoMuteHeadset.isChecked
        prefs.includeAllPlayers = switchAllPlayers.isChecked
        prefs.connectionMode = when (radioConnectionMode.checkedRadioButtonId) {
            R.id.radioModeLan -> "lan_only"
            R.id.radioModeRemote -> "remote_only"
            else -> "auto"
        }
    }

    private fun checkReady(): Boolean {
        if (prefs.signalSecret.isBlank()) {
            Toast.makeText(this, "Renseigne la clé d'appairage (ou scanne le QR Code PC).", Toast.LENGTH_LONG).show()
            return false
        }
        if (prefs.connectionMode == "remote_only" && prefs.signalUrl.isBlank()) {
            Toast.makeText(this, "Renseigne l'URL WebSocket du serveur distant.", Toast.LENGTH_LONG).show()
            return false
        }
        return true
    }

    companion object {
        const val EXTRA_AUTO_START_AUDIO = "auto_start_audio"
    }
}
