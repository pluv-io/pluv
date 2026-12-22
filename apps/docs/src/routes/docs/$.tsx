import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/layouts/docs/page";
import { Suspense, use } from "react";
import { getMDXComponents } from "@/components/mdx";
import { baseOptions } from "@/lib/layout.shared";
import { createPageHead } from "@/lib/seo";
import { docsClient, source } from "@/lib/source";

const serverLoader = createServerFn({
    method: "GET",
})
    .validator((slugs: string[]) => slugs)
    .handler(async ({ data: slugs }) => {
        const page = source.getPage(slugs);
        if (!page) throw notFound();

        return {
            path: page.path,
            url: page.url,
            title: page.data.title as string,
            description: page.data.description as string | undefined,
            pageTree: await source.serializePageTree(source.getPageTree()),
        };
    });

export const Route = createFileRoute("/docs/$")({
    component: () => {
        return <Page />;
    },
    loader: async ({ params }) => {
        const slugs = params._splat?.split("/") ?? [];
        const data = await serverLoader({ data: slugs });
        await docsClient.getPage(data.path)?.preload();
        return data;
    },
    head: ({ loaderData }) => {
        if (!loaderData) return {};

        return createPageHead({
            title: loaderData.title,
            description: loaderData.description,
            url: loaderData.url,
            type: "article",
        });
    },
});

const DocsPageContent = ({
    path,
    title,
    description,
}: {
    path: string;
    title: string;
    description?: string;
}) => {
    const page = docsClient.getPage(path);
    if (!page) throw new Error(`unknown page: ${path}`);

    const { toc } = use(page.load());
    const MDX = page.body;

    return (
        <DocsPage toc={toc}>
            <DocsTitle>{title}</DocsTitle>
            <DocsDescription className="text-sm">{description}</DocsDescription>
            <DocsBody className="prose-sm">
                <MDX components={getMDXComponents()} />
            </DocsBody>
        </DocsPage>
    );
};

const Page = () => {
    const data = useFumadocsLoader(Route.useLoaderData());

    return (
        <DocsLayout {...baseOptions()} tree={data.pageTree} sidebar={{ className: "text-xs" }}>
            <Suspense>
                <DocsPageContent
                    path={data.path}
                    title={data.title}
                    description={data.description}
                />
            </Suspense>
        </DocsLayout>
    );
};
