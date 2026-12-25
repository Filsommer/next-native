// Installed probe for NNGeolocation, run only on a locked emulator (run.sh). Simulate a denial
// remembered by the app, then an external grant. Only the GPS provider produces fixes.
package dev.nextnative.kit.phonecheckfixes;

import android.app.Activity;
import android.location.Criteria;
import android.location.Location;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import dev.nextnative.js.NNGeolocation;
import kotlin.Unit;

@SuppressWarnings("deprecation")
public class Check extends Activity {
    private static final String TAG = "NNLocationCheck";
    private static final String[] PROVIDERS = {"fused", "network", "gps"};
    private final Handler main = new Handler(Looper.getMainLooper());
    private NNGeolocation geo;
    private LocationManager manager;
    private long started;
    private boolean running;
    private int attempt;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        manager = getSystemService(LocationManager.class);
        getSharedPreferences("nn-permissions", 0).edit().putBoolean("location-denied", true).apply();
        geo = new NNGeolocation(this, (name, args) -> {
            String message = (String) args[1];
            runOnUiThread(() -> complete(message.contains("\"position\"") ? "fix" : "error"));
            return Unit.INSTANCE;
        });
    }

    @Override protected void onResume() {
        super.onResume();
        String state = (String) geo.call(new Object[]{"state"});
        Log.i(TAG, "resume " + state);
        if (!"granted".equals(state) || attempt != 0) return;
        for (String p : PROVIDERS) {
            manager.addTestProvider(p, false, false, false, false, false, false, false,
                    Criteria.POWER_LOW, Criteria.ACCURACY_FINE);
            manager.setTestProviderEnabled(p, true);
            if (!manager.isProviderEnabled(p)) throw new IllegalStateException(p + " disabled");
        }
        request();
    }

    private void request() {
        attempt++;
        running = true;
        started = SystemClock.elapsedRealtime();
        geo.call(new Object[]{"start", false});
        main.postDelayed(() -> complete("timeout"), 15000);
        main.postDelayed(this::feed, 500);
    }

    private void feed() {
        Location fix = new Location("gps");
        fix.setTime(System.currentTimeMillis());
        fix.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
        fix.setLatitude(10 + attempt);
        fix.setLongitude(12);
        fix.setAccuracy(5);
        manager.setTestProviderLocation("gps", fix);
        main.postDelayed(this::feed, 500);
    }

    private void complete(String result) {
        if (!running) return;
        running = false;
        main.removeCallbacksAndMessages(null);
        geo.call(new Object[]{"stop"});
        Log.i(TAG, result + " " + attempt + " ms=" + (SystemClock.elapsedRealtime() - started));
        if (attempt == 1) main.postDelayed(this::request, 500);
        else main.postDelayed(() -> {
            for (String p : PROVIDERS) manager.removeTestProvider(p);
            Log.i(TAG, "done");
            finish();
        }, 500);
    }
}
