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

const MESSAGE =
  'Handle or report the failure, return a checked fallback value, or declare an intentional exception with acceptFailure("<specific reason>", error) (docs/project-guardrails.md#typed-asynchronous-work).';

function isUndefinedValue(expression) {
  return (
    (expression?.type === "Identifier" && expression.name === "undefined") ||
    (expression?.type === "UnaryExpression" &&
      expression.operator === "void" &&
      expression.argument.type === "Literal" &&
      expression.argument.value === 0)
  );
}

function discardsOnly(statements) {
  return statements.every(
    (statement) =>
      statement.type === "EmptyStatement" ||
      (statement.type === "ReturnStatement" &&
        (!statement.argument || isUndefinedValue(statement.argument))) ||
      (statement.type === "ExpressionStatement" &&
        isUndefinedValue(statement.expression)),
  );
}

function isFunction(node) {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

function discardingFunction(fn) {
  return fn.body.type === "BlockStatement"
    ? discardsOnly(fn.body.body)
    : isUndefinedValue(fn.body);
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

function discardingTsFunction(fn) {
  const body = fn.body;
  if (!body) return false;
  return ts.isBlock(body)
    ? body.statements.every(
        (statement) =>
          ts.isEmptyStatement(statement) ||
          (ts.isReturnStatement(statement) &&
            (!statement.expression || undefinedTs(statement.expression))) ||
          (ts.isExpressionStatement(statement) &&
            undefinedTs(statement.expression)),
      )
    : undefinedTs(body);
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

function variableNamed(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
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

function discardingReference(context, node) {
  if (node.type !== "Identifier") return false;
  const services = context.sourceCode.parserServices;
  if (services?.program) {
    const checker = services.program.getTypeChecker();
    let symbol = checker.getSymbolAtLocation(
      services.esTreeNodeToTSNodeMap.get(node),
    );
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    const fn = declaration && tsFunctionOf(declaration);
    return Boolean(fn && discardingTsFunction(fn));
  }
  const fn = localFunction(context.sourceCode.getScope(node), node.name);
  return Boolean(fn && discardingFunction(fn));
}

function catchDiscards(statements) {
  return statements.every(
    (statement) =>
      (statement.type === "ReturnStatement" && !statement.argument) ||
      (statement.type === "ExpressionStatement" &&
        isUndefinedValue(statement.expression)),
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

function returnsOnlyConstant(fn) {
  if (fn.body.type !== "BlockStatement") return constantValue(fn.body);
  return (
    fn.body.body.length === 1 &&
    fn.body.body[0].type === "ReturnStatement" &&
    fn.body.body[0].argument !== null &&
    constantValue(fn.body.body[0].argument)
  );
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

function reasonText(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  return "";
}

function acceptedFailure(call, context) {
  const [reason, error] = call.arguments;
  const text = reasonText(reason).trim();
  if (text.length < 20 || text.split(/\s+/).length < 4) return false;
  if (error?.type !== "Identifier") return false;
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

function declaredAcceptFailure(context, call) {
  const services = context.sourceCode.parserServices;
  if (services?.program) {
    const checker = services.program.getTypeChecker();
    let symbol = checker.getSymbolAtLocation(
      services.esTreeNodeToTSNodeMap.get(call.callee),
    );
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return Boolean(
      symbol?.valueDeclaration
        ?.getSourceFile()
        .fileName.endsWith("/src/lib/diagnostics/accepted-failure.ts"),
    );
  }
  const fn = localFunction(context.sourceCode.getScope(call), call.callee.name);
  return Boolean(fn && !discardingFunction(fn));
}

export const noDiscardedRejection = {
  meta: {
    type: "problem",
    schema: [],
    messages: { rejection: MESSAGE },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: "rejection" });
    return {
      CatchClause(node) {
        const statements = node.body.body.filter(
          (statement) => statement.type !== "EmptyStatement",
        );
        if (
          catchDiscards(statements) ||
          (statements.length > 0 &&
            statements.every(
              (statement) =>
                statement.type === "ExpressionStatement" &&
                statement.expression.type === "CallExpression" &&
                discardingReference(context, statement.expression.callee),
            ))
        )
          report(node);
      },
      CallExpression(node) {
        const { callee, arguments: args } = node;
        if (callee.type === "Identifier" && callee.name === "acceptFailure") {
          if (
            !acceptedFailure(node, context) ||
            !declaredAcceptFailure(context, node)
          )
            report(node);
          return;
        }
        if (callee.type !== "MemberExpression") return;
        const method = callee.computed
          ? callee.property.value
          : callee.property.name;
        const handler =
          method === "catch"
            ? args[0]
            : method === "then"
              ? args[1]
              : undefined;
        if (!handler) return;
        if (isFunction(handler)) {
          if (
            discardingFunction(handler) ||
            (method === "catch" &&
              returnsOnlyConstant(handler) &&
              resultDiscarded(context, node))
          )
            report(handler);
        } else if (
          (handler.type === "Identifier" && handler.name === "acceptFailure") ||
          discardingReference(context, handler)
        )
          report(handler);
      },
    };
  },
};
