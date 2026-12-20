package app.khaata.personal;

import android.app.job.*;

public final class ExpenseJob extends JobService {
    @Override public boolean onStartJob(JobParameters job) {
        ExpenseStore.worker.execute(() -> jobFinished(job,new ExpenseStore(this).drain()));
        return true;
    }
    @Override public boolean onStopJob(JobParameters job) { return true; }
}
