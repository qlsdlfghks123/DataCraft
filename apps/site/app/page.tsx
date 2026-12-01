import { DownloadCta } from "@/components/download-cta";
import { Faq } from "@/components/faq";
import { FeatureRows } from "@/components/feature-rows";
import { Hero } from "@/components/hero";
import { InstallSteps } from "@/components/install-steps";
import { PrivacyCards } from "@/components/privacy-cards";
import { WorkflowBand } from "@/components/workflow-band";
import { getLatestRelease } from "@/lib/release";

export default async function HomePage() {
  const latest = await getLatestRelease();
  return (
    <>
      <Hero latest={latest} />
      <WorkflowBand />
      <FeatureRows />
      <PrivacyCards />
      <InstallSteps />
      <Faq />
      <section aria-labelledby="cta-title" className="mx-auto max-w-6xl px-4 pt-8 sm:px-6">
        <div className="flex flex-col items-center gap-5 rounded-3xl bg-primary/95 px-6 py-12 text-center text-primary-foreground">
          <h2 id="cta-title" className="text-2xl font-bold tracking-tight sm:text-3xl">
            지금 내 PC에서 시작하세요
          </h2>
          <p className="max-w-lg text-primary-foreground/85">
            설치 파일 하나면 됩니다. 저장소에 든 예제 파일(sales.csv, products.csv)로 바로 따라 해 볼 수 있습니다.
          </p>
          <div className="rounded-2xl bg-background px-5 py-4 text-foreground">
            <DownloadCta latest={latest} showGithub={false} />
          </div>
        </div>
      </section>
    </>
  );
}
