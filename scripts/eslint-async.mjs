const noVoidPromise = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      rejection:
        "Do not erase a Promise with void; await, return, or attach an explicit rejection handler without void.",
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services.program.getTypeChecker();
    return {
      UnaryExpression(node) {
        if (node.operator !== "void") return;
        const expression = services.esTreeNodeToTSNodeMap.get(node.argument);
        const type = checker.getTypeAtLocation(expression);
        const types = type.isUnion() ? type.types : [type];
        if (
          types.some((item) => {
            const then = item.getProperty("then");
            return (
              then &&
              checker
                .getTypeOfSymbolAtLocation(then, expression)
                .getCallSignatures().length > 0
            );
          })
        )
          context.report({ node, messageId: "rejection" });
      },
    };
  },
};
export default noVoidPromise;

import ts from "typescript";
import { readFileSync } from "node:fs";

const acceptedFailureReasons = Object.fromEntries(
  [
    ...readFileSync(
      new URL(
        "../src/lib/diagnostics/accepted-failure-reasons.ts",
        import.meta.url,
      ),
      "utf8",
    ).matchAll(/^\s+"([a-z-]+)":/gm),
  ].map((match) => [match[1], true]),
);

const MESSAGE =
  "A failure must be used: report it, rethrow it, return or record something derived from it, or declare acceptFailure(<registered reason>, error) (docs/project-guardrails.md#typed-asynchronous-work).";
const MISSING_REASON =
  "acceptFailure needs a reason code registered in src/lib/diagnostics/accepted-failure-reasons.ts, passed as that handler's own error (docs/project-guardrails.md#typed-asynchronous-work).";

const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

function isUndefinedValue(node) {
  return (
    (node?.type === "Identifier" && node.name === "undefined") ||
    (node?.type === "UnaryExpression" &&
      node.operator === "void" &&
      node.argument.type === "Literal" &&
      node.argument.value === 0)
  );
}

function constantValue(node) {
  return (
    node.type === "Literal" ||
    isUndefinedValue(node) ||
    (node.type === "TemplateLiteral" && node.expressions.length === 0) ||
    (node.type === "ArrayExpression" && node.elements.length === 0) ||
    (node.type === "ObjectExpression" && node.properties.length === 0)
  );
}

function variableNamed(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
}

function usesVariable(variable, node) {
  const range = node.range;
  return variable.references.some(
    (reference) =>
      reference.identifier.range[0] >= range[0] &&
      reference.identifier.range[1] <= range[1] &&
      !(
        reference.identifier.parent?.type === "UnaryExpression" &&
        reference.identifier.parent.operator === "void"
      ),
  );
}

function usesFailure(context, handler) {
  const parameter =
    handler.type === "CatchClause" ? handler.param : handler.params[0];
  if (!parameter) return false;
  if (parameter.type !== "Identifier") return true;
  const variable = context.sourceCode
    .getDeclaredVariables(handler)
    .find((item) => item.name === parameter.name);
  return Boolean(variable && usesVariable(variable, handler.body));
}

function tsFunctionOf(declaration) {
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isArrowFunction(declaration)
  )
    return declaration;
  if (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer &&
    (ts.isArrowFunction(declaration.initializer) ||
      ts.isFunctionExpression(declaration.initializer))
  )
    return declaration.initializer;
}

function resolveTsFunction(context, node) {
  const services = context.sourceCode.parserServices;
  if (!services?.program) return undefined;
  const checker = services.program.getTypeChecker();
  let symbol = checker.getSymbolAtLocation(
    services.esTreeNodeToTSNodeMap.get(node),
  );
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  return {
    fn: declaration && tsFunctionOf(declaration),
    file: declaration?.getSourceFile().fileName,
  };
}

function localFunction(scope, name) {
  const variable = variableNamed(scope, name);
  if (variable?.defs.length !== 1) return;
  const [definition] = variable.defs;
  if (definition.type === "FunctionName") return definition.node;
  if (
    definition.type === "Variable" &&
    variable.references.filter((use) => use.isWrite()).length === 1 &&
    isFunction(definition.node.init)
  )
    return definition.node.init;
}

function tsDoesNothing(fn, seen = new Set()) {
  if (!fn?.body || seen.has(fn)) return false;
  seen.add(fn);
  const body = fn.body;
  const statements = ts.isBlock(body) ? body.statements : [];
  if (!ts.isBlock(body)) return undefinedTs(body);
  return statements.every(
    (statement) =>
      ts.isEmptyStatement(statement) ||
      (ts.isReturnStatement(statement) &&
        (!statement.expression || undefinedTs(statement.expression))) ||
      (ts.isExpressionStatement(statement) &&
        (undefinedTs(statement.expression) ||
          ts.isVoidExpression(statement.expression))),
  );
}

function undefinedTs(node) {
  const expression = ts.skipParentheses(node);
  return (
    (ts.isIdentifier(expression) && expression.text === "undefined") ||
    (ts.isVoidExpression(expression) &&
      ts.isNumericLiteral(expression.expression) &&
      expression.expression.text === "0")
  );
}

function jsDoesNothing(fn) {
  if (fn.body.type !== "BlockStatement") return isUndefinedValue(fn.body);
  return fn.body.body.every(
    (statement) =>
      statement.type === "EmptyStatement" ||
      (statement.type === "ReturnStatement" &&
        (!statement.argument || isUndefinedValue(statement.argument))) ||
      (statement.type === "ExpressionStatement" &&
        (isUndefinedValue(statement.expression) ||
          (statement.expression.type === "UnaryExpression" &&
            statement.expression.operator === "void"))),
  );
}

function referenceDoesNothing(context, node) {
  if (node.type !== "Identifier") return false;
  const resolved = resolveTsFunction(context, node);
  if (resolved) return tsDoesNothing(resolved.fn);
  const fn = localFunction(context.sourceCode.getScope(node), node.name);
  return Boolean(fn && jsDoesNothing(fn));
}

function unverifiableImport(context, node) {
  if (node.type !== "Identifier" || context.sourceCode.parserServices?.program)
    return false;
  const variable = variableNamed(context.sourceCode.getScope(node), node.name);
  return variable?.defs.some(
    (definition) => definition.type === "ImportBinding",
  );
}

function callsNoOp(context, node) {
  return (
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    referenceDoesNothing(context, node.callee)
  );
}

function discards(context, statement) {
  if (statement.type === "EmptyStatement") return true;
  if (statement.type === "ReturnStatement")
    return !statement.argument || isUndefinedValue(statement.argument);
  if (statement.type === "VariableDeclaration")
    return statement.declarations.every(
      (declaration) => !declaration.init || constantValue(declaration.init),
    );
  if (statement.type === "ExpressionStatement")
    return (
      isUndefinedValue(statement.expression) ||
      (statement.expression.type === "UnaryExpression" &&
        statement.expression.operator === "void") ||
      callsNoOp(context, statement.expression)
    );
  return false;
}

function bodyDiscards(context, body) {
  const statements = body.type === "BlockStatement" ? body.body : [body];
  if (body.type !== "BlockStatement")
    return isUndefinedValue(body) || callsNoOp(context, body);
  return statements.every((statement) => discards(context, statement));
}

function handlerFailsToUseError(context, handler) {
  return isFunction(handler) && bodyDiscards(context, handler.body);
}

function resultDiscarded(context, call) {
  let node = call;
  let parent = context.sourceCode.getAncestors(call).at(-1);
  while (
    parent?.type === "AwaitExpression" ||
    parent?.type === "ChainExpression"
  ) {
    node = parent;
    parent = context.sourceCode.getAncestors(parent).at(-1);
  }
  return parent?.type === "ExpressionStatement" && parent.expression === node;
}

function registeredReason(node) {
  return node?.type === "Literal" &&
    typeof node.value === "string" &&
    Object.hasOwn(acceptedFailureReasons, node.value)
    ? node.value
    : undefined;
}

function acceptCallValid(call, context) {
  const [reason, error] = call.arguments;
  if (!registeredReason(reason) || error?.type !== "Identifier") return false;
  for (const ancestor of context.sourceCode.getAncestors(call).reverse()) {
    if (ancestor.type === "CatchClause")
      return (
        ancestor.param?.type === "Identifier" &&
        ancestor.param.name === error.name
      );
    if (isFunction(ancestor))
      return (
        ancestor.params[0]?.type === "Identifier" &&
        ancestor.params[0].name === error.name
      );
  }
  return false;
}

function isSharedAcceptFailure(context, call) {
  const resolved = resolveTsFunction(context, call.callee);
  if (resolved)
    return Boolean(
      resolved.file?.endsWith("/src/lib/diagnostics/accepted-failure.ts"),
    );
  const fn = localFunction(context.sourceCode.getScope(call), call.callee.name);
  return !fn || !jsDoesNothing(fn);
}

export const noDiscardedRejection = {
  meta: {
    type: "problem",
    schema: [],
    messages: { rejection: MESSAGE, reason: MISSING_REASON },
  },
  create(context) {
    const report = (node, messageId = "rejection") =>
      context.report({ node, messageId });
    return {
      CatchClause(node) {
        if (node.param && usesFailure(context, node)) return;
        if (bodyDiscards(context, node.body)) report(node);
      },
      CallExpression(node) {
        const { callee, arguments: args } = node;
        if (callee.type === "Identifier" && callee.name === "acceptFailure") {
          if (
            !acceptCallValid(node, context) ||
            !isSharedAcceptFailure(context, node)
          )
            report(node, "reason");
          return;
        }
        if (callee.type !== "MemberExpression") {
          return;
        }
        const method = callee.computed
          ? callee.property.value
          : callee.property.name;
        if (
          method === "allSettled" &&
          callee.object.type === "Identifier" &&
          callee.object.name === "Promise" &&
          resultDiscarded(context, node)
        )
          return report(node);
        const handler =
          method === "catch"
            ? args[0]
            : method === "then"
              ? args[1]
              : undefined;
        if (!handler) return;
        if (isFunction(handler)) {
          if (
            handlerFailsToUseError(context, handler) ||
            (method === "catch" &&
              handler.body.type !== "BlockStatement" &&
              constantValue(handler.body) &&
              resultDiscarded(context, node))
          )
            report(handler);
        } else if (
          (handler.type === "Identifier" && handler.name === "acceptFailure") ||
          referenceDoesNothing(context, handler) ||
          unverifiableImport(context, handler)
        )
          report(handler);
      },
    };
  },
};
