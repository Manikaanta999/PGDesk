import React from 'react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AboutPgMantraContent } from '../../components/about/AboutPgMantraContent';

export function AboutDashboardPage() {
  return (
    <DashboardLayout title="About PGMantra" breadcrumb="Home / About PGMantra">
      <div className="mx-auto max-w-5xl">
        <AboutPgMantraContent variant="owner" />
      </div>
    </DashboardLayout>
  );
}
