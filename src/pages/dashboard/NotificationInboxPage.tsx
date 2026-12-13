import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { NotificationInbox } from '../../components/notifications/NotificationInbox';
export function NotificationInboxPage(){return <DashboardLayout title="Inbox" breadcrumb="Notifications"><NotificationInbox audience="owner"/></DashboardLayout>;}
