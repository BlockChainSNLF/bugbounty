import { BountyDetail } from "../../../components/bounty-detail";

type BountyPageProps = {
  params: Promise<{ id: string }>;
};

export default async function BountyPage({ params }: BountyPageProps) {
  const { id } = await params;
  return <BountyDetail id={id} />;
}
