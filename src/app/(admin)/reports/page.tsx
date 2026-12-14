import { londonDay } from "@/lib/mailboxHistory";
import { listUploads } from "@/lib/report";
import { ReportBuilder } from "./ReportBuilder";

export const dynamic = "force-dynamic";

export default async function Reports() {
  const uploads = await listUploads();
  return (
    <>
      <section className="dash-hero">
        <div>
          <h1>Reports</h1>
          <p>Pick a file you uploaded, or a date range, and see how those leads did: audits, emails, bounces, replies and bookings. Export it to Excel.</p>
        </div>
      </section>
      <ReportBuilder today={londonDay(0)} uploads={uploads} />
    </>
  );
}
