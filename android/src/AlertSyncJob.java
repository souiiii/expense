package app.khaata.personal;

import android.app.job.*;

public final class AlertSyncJob extends JobService {
    @Override public boolean onStartJob(JobParameters job) {
        AlertStore.worker.execute(() -> jobFinished(job, new AlertStore(this, null).drain()));
        return true;
    }
    @Override public boolean onStopJob(JobParameters job) { return true; }
}
