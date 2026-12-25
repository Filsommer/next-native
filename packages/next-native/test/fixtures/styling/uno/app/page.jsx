import Card from './card'

export default function Page() {
  return <Card
    card="[--paper:#ffffff] [--ink:#162338] dark:[--paper:#22334a] dark:[--ink:#f1f5ff]
      flex flex-col gap-20px p-24px bg-[var(--paper)] text-[color:var(--ink)] rounded-20px
      wide:flex-row wide:justify-between wide:items-center"
    title="text-26px leading-36px font-bold"
    text="text-16px leading-24px"
    button="bg-[#006858] text-white h-44px w-104px text-16px font-bold rounded-12px hover:bg-[#008477] active:bg-[#903638]"
    signal="block w-44px h-8px rounded-4px bg-[#eb774d] animate-tide animate-alternate"
  />
}
