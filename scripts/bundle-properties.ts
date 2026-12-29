import ts from 'typescript';

// Rolldown renames by spelling, across the entire bundle. Start with
// members owned by the engine. A single use in a host declaration, public
// option or runtime string must veto that spelling everywhere.
export function internalProperties(): RegExp {
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        types: []
    };
    // Only this syntax pass can skip documentation. The declarations and
    // TypeDoc are produced separately and retain all public comments.
    const host = ts.createCompilerHost(options, true);
    host.jsDocParsingMode = ts.JSDocParsingMode.ParseNone;
    const program = ts.createProgram(['src/index.ts', 'src/global.d.ts'], options, host);
    const members = new Set<string>();
    const reserved = new Set(['__proto__', 'constructor', 'prototype']);

    for (const source of program.getSourceFiles()) {
        // Config, Cache, Context, Bounds and the other public helpers must
        // also work with objects created by a different copy of the library.
        const internal =
            !source.isDeclarationFile &&
            /(?:^|\/)src\/(?:css|dom|render)\//.test(source.fileName) &&
            !source.fileName.endsWith('/bounds.ts');

        const visit = (node: ts.Node) => {
            if (ts.isStringLiteralLike(node) && !ts.isLiteralTypeNode(node.parent)) {
                reserved.add(node.text);
            } else if (
                ts.isPropertyAccessExpression(node) &&
                ts.isIdentifier(node.expression) &&
                node.expression.text === 'FEATURES'
            ) {
                members.add(node.name.text);
            } else if (
                (ts.isClassElement(node) && ts.isClassDeclaration(node.parent)) ||
                (ts.isParameter(node) && ts.isParameterPropertyDeclaration(node, node.parent))
            ) {
                if (node.name && ts.isIdentifier(node.name)) (internal ? members : reserved).add(node.name.text);
            } else if ((ts.isPropertySignature(node) || ts.isMethodSignature(node)) && ts.isIdentifier(node.name)) {
                // Protect ambient extensions and inline host types even
                // when declared alongside the renderer.
                const owner = ts.isInterfaceDeclaration(node.parent)
                    ? node.parent
                    : ts.findAncestor(node, ts.isTypeAliasDeclaration);
                if (!internal || !owner || /(?:Options|Like|ComputedStyle)$/.test(owner.name.text)) {
                    reserved.add(node.name.text);
                } else if (ts.isInterfaceDeclaration(owner)) {
                    members.add(node.name.text);
                }
            }
            ts.forEachChild(node, visit);
        };
        ts.forEachChild(source, visit);
    }

    const names = [...members].filter((key) => /^[a-zA-Z_]\w{2,}$/.test(key) && !reserved.has(key));
    return new RegExp(`^(?:${names.join('|')})$`);
}
