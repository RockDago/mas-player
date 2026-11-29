const fs = require('fs');
const path = require('path');

console.log('[patch-expo-jsi] Starting patch for ExpoModulesJSI Swift 6.2 compatibility...');

// 1. Patch RuntimeScheduler.h (removes SWIFT_RETURNS_RETAINED on constructors)
const runtimeSchedulerPath = path.resolve(__dirname, '../node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI-Cxx/include/RuntimeScheduler.h');
if (fs.existsSync(runtimeSchedulerPath)) {
  let content = fs.readFileSync(runtimeSchedulerPath, 'utf8');
  if (content.includes('SWIFT_RETURNS_RETAINED RuntimeScheduler')) {
    content = content.replace(/SWIFT_RETURNS_RETAINED RuntimeScheduler/g, 'RuntimeScheduler');
    fs.writeFileSync(runtimeSchedulerPath, content, 'utf8');
    console.log('[patch-expo-jsi] Successfully patched RuntimeScheduler.h');
  } else {
    console.log('[patch-expo-jsi] RuntimeScheduler.h already patched.');
  }
} else {
  console.log('[patch-expo-jsi] RuntimeScheduler.h not found, skipping.');
}

// 2. Patch JavaScriptRuntime.swift (fixes sending ... risks causing data races without nil crashes)
const jsRuntimePath = path.resolve(__dirname, '../node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Runtime/JavaScriptRuntime.swift');
if (fs.existsSync(jsRuntimePath)) {
  let content = fs.readFileSync(jsRuntimePath, 'utf8');

  // Fix 1: getter
  if (content.includes('nonisolated(unsafe) let resultPtr = resultPtr')) {
    content = content.replace(
      /let propertyName = String\(cString: propertyName\)\s+nonisolated\(unsafe\) let resultPtr = resultPtr\s+return withGuaranteedContext\(context\) { \(context: HostObjectContext, runtime\) in\s+return JavaScriptActor\.assumeIsolated {/m,
      `let propertyName = String(cString: propertyName)
      let resultPtrBits = Int(bitPattern: resultPtr)

      return withGuaranteedContext(context) { (context: HostObjectContext, runtime) in
        return JavaScriptActor.assumeIsolated {
          guard let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }`
    );
  } else if (content.includes('let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits)!')) {
    content = content.replace(
      /let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>\(bitPattern: resultPtrBits\)!/g,
      'guard let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }'
    );
  }

  // Fix 2 & 3: createFunctionClosure overloads (handling both pristine and partially patched)
  if (content.includes('nonisolated(unsafe) let thisPtr = thisPtr')) {
    content = content.replace(
      /nonisolated\(unsafe\) let thisPtr = thisPtr\s+nonisolated\(unsafe\) let argumentsPtr = argumentsPtr\s+nonisolated\(unsafe\) let resultPtr = resultPtr\s+\/\/ See `withGuaranteedContext`[^\n]*\s+\/\/[^\n]*\s+return withGuaranteedContext\(context\) { \(context: HostFunctionContext, runtime\) in\s+return JavaScriptActor\.assumeIsolated {/m,
      `let thisPtrBits = Int(bitPattern: thisPtr)
    let argumentsPtrBits = Int(bitPattern: argumentsPtr)
    let resultPtrBits = Int(bitPattern: resultPtr)

    return withGuaranteedContext(context) { (context: HostFunctionContext, runtime) in
      return JavaScriptActor.assumeIsolated {
        guard let thisPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: thisPtrBits),
              let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }
        let argumentsPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: argumentsPtrBits)`
    );

    content = content.replace(
      /nonisolated\(unsafe\) let thisPtr = thisPtr\s+nonisolated\(unsafe\) let argumentsPtr = argumentsPtr\s+nonisolated\(unsafe\) let resultPtr = resultPtr\s+\/\/ See `withGuaranteedContext`[^\n]*\s+\/\/[^\n]*\s+return withGuaranteedContext\(context\) { \(context: UnownedThisHostFunctionContext, runtime\) in\s+return JavaScriptActor\.assumeIsolated {/m,
      `let thisPtrBits = Int(bitPattern: thisPtr)
    let argumentsPtrBits = Int(bitPattern: argumentsPtr)
    let resultPtrBits = Int(bitPattern: resultPtr)

    return withGuaranteedContext(context) { (context: UnownedThisHostFunctionContext, runtime) in
      return JavaScriptActor.assumeIsolated {
        guard let thisPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: thisPtrBits),
              let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }
        let argumentsPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: argumentsPtrBits)`
    );
  }

  // Clean up any remaining force-unwraps on thisPtr, argumentsPtr, resultPtr
  content = content.replace(
    /let thisPtr = UnsafePointer<facebook\.jsi\.Value>\(bitPattern: thisPtrBits\)!\s+let argumentsPtr = UnsafePointer<facebook\.jsi\.Value>\(bitPattern: argumentsPtrBits\)\s+guard let resultPtr = UnsafeMutablePointer<facebook\.jsi\.Value>\(bitPattern: resultPtrBits\) else \{ return false \}/g,
    `guard let thisPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: thisPtrBits),
              let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }
        let argumentsPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: argumentsPtrBits)`
  );
  content = content.replace(
    /let thisPtr = UnsafePointer<facebook\.jsi\.Value>\(bitPattern: thisPtrBits\)!\s+let argumentsPtr = UnsafePointer<facebook\.jsi\.Value>\(bitPattern: argumentsPtrBits\)!\s+let resultPtr = UnsafeMutablePointer<facebook\.jsi\.Value>\(bitPattern: resultPtrBits\)!/g,
    `guard let thisPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: thisPtrBits),
              let resultPtr = UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultPtrBits) else { return false }
        let argumentsPtr = UnsafePointer<facebook.jsi.Value>(bitPattern: argumentsPtrBits)`
  );

  fs.writeFileSync(jsRuntimePath, content, 'utf8');
  console.log('[patch-expo-jsi] Successfully patched JavaScriptRuntime.swift');
} else {
  console.log('[patch-expo-jsi] JavaScriptRuntime.swift not found, skipping.');
}

// 3. Patch Conversions.swift (extends tuple argument conversion limit from 10 to 16)
const conversionsPath = path.resolve(__dirname, '../node_modules/expo-modules-core/ios/Core/Conversions.swift');
if (fs.existsSync(conversionsPath)) {
  let content = fs.readFileSync(conversionsPath, 'utf8');
  if (content.includes('limit: 10')) {
    const oldCase10 = `    case 10:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9]) as? Args
    default:
      throw TooManyArgumentsException((count: array.count, limit: 10))`;

    const newCases = `    case 10:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9]) as? Args
    case 11:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10]) as? Args
    case 12:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10], array[11]) as? Args
    case 13:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10], array[11], array[12]) as? Args
    case 14:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10], array[11], array[12], array[13]) as? Args
    case 15:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10], array[11], array[12], array[13], array[14]) as? Args
    case 16:
      return (array[0], array[1], array[2], array[3], array[4], array[5], array[6], array[7], array[8], array[9], array[10], array[11], array[12], array[13], array[14], array[15]) as? Args
    default:
      throw TooManyArgumentsException((count: array.count, limit: 16))`;

    content = content.replace(oldCase10, newCases);
  fs.writeFileSync(conversionsPath, content, 'utf8');
    console.log('[patch-expo-jsi] Successfully patched Conversions.swift (tuple limit extended to 16)');
  } else {
    console.log('[patch-expo-jsi] Conversions.swift already patched.');
  }
} else {
  console.log('[patch-expo-jsi] Conversions.swift not found, skipping.');
}

// 4. Patch JavaScriptObject.swift (fixes sending 'slot' risks causing data races in withEncodedValue)
const jsObjectPath = path.resolve(__dirname, '../node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Runtime/Values/JavaScriptObject.swift');
if (fs.existsSync(jsObjectPath)) {
  let content = fs.readFileSync(jsObjectPath, 'utf8');
  if (content.includes('let slotBits = Int(bitPattern: slot)')) {
    console.log('[patch-expo-jsi] JavaScriptObject.swift already patched.');
  } else if (content.includes('nonisolated(unsafe) let slot = buffer.baseAddress!')) {
    const updated = content.replace(
      /nonisolated\(unsafe\) let slot = buffer\.baseAddress!\r?\n(\s*)expo\.emplaceUndefined\(slot\)\r?\n(\s*)defer \{\r?\n\s*expo\.destroyValues\(slot, 1\)\r?\n\s*\}\r?\n(\s*)\/\/ The runtime can't be deallocated during a call on its JavaScript thread, so it's borrowed without\r?\n(\s*)\/\/ a retain\.\r?\n(\s*)try runtime\._withUnsafeGuaranteedRef \{ runtime in\r?\n(\s*)try JavaScriptActor\.assumeIsolated \{\r?\n(\s*)try encode\(JavaScriptValue\.Slot\(slot\), runtime\)/,
      `let slot = buffer.baseAddress!\n$1let slotBits = Int(bitPattern: slot)\n$1expo.emplaceUndefined(slot)\n$2defer {\n$2  expo.destroyValues(slot, 1)\n$2}\n$3// The runtime can't be deallocated during a call on its JavaScript thread, so it's borrowed without\n$4// a retain.\n$5try runtime._withUnsafeGuaranteedRef { runtime in\n$6try JavaScriptActor.assumeIsolated {\n$7try encode(JavaScriptValue.Slot(UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: slotBits)!), runtime)`
    );
    if (updated === content) {
      console.error('[patch-expo-jsi] ERROR: JavaScriptObject.swift anchor did not match!');
      process.exit(1);
    }
    fs.writeFileSync(jsObjectPath, updated, 'utf8');
    console.log('[patch-expo-jsi] Successfully patched JavaScriptObject.swift');
  } else {
    console.error('[patch-expo-jsi] ERROR: JavaScriptObject.swift has unexpected contents!');
    process.exit(1);
  }
} else {
  console.log('[patch-expo-jsi] JavaScriptObject.swift not found, skipping.');
}

// 5. Patch JavaScriptFunction.swift (fixes sending 'arguments'/'result' risks causing data races)
const jsFunctionPath = path.resolve(__dirname, '../node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Runtime/Values/JavaScriptFunction.swift');
if (fs.existsSync(jsFunctionPath)) {
  let content = fs.readFileSync(jsFunctionPath, 'utf8');
  if (content.includes('let argumentsBits = Int(bitPattern: arguments)')) {
    console.log('[patch-expo-jsi] JavaScriptFunction.swift already patched.');
  } else if (content.includes('nonisolated(unsafe) let arguments = storage.baseAddress!')) {
    const updated = content.replace(
      /nonisolated\(unsafe\) let arguments = storage\.baseAddress!\r?\n(\s*)nonisolated\(unsafe\) let result = arguments \+ argumentCount\r?\n(\s*)for index in 0\.\.\.argumentCount \{\r?\n\s*expo\.emplaceUndefined\(arguments \+ index\)\r?\n\s*\}\r?\n\s*defer \{\r?\n\s*expo\.destroyValues\(arguments, argumentCount \+ 1\)\r?\n\s*\}\r?\n\s*try JavaScriptActor\.assumeIsolated \{\r?\n(\s*)try emplacing\(JavaScriptValuesBuffer\(runtime, start: arguments, count: argumentCount\), runtime\)\r?\n\s*\}\r?\n\s*try throwCppErrorUnlessSucceeded\(\r?\n\s*expo\.callFunctionInto\(runtime\.pointee, pointee, arguments, argumentCount, result\)\r?\n\s*\)\r?\n\s*try JavaScriptActor\.assumeIsolated \{\r?\n(\s*)try withResult\(JavaScriptUnownedValue\(runtime\.pointee, result\), runtime\)/,
      `let arguments = storage.baseAddress!\n$1let result = arguments + argumentCount\n$1let argumentsBits = Int(bitPattern: arguments)\n$1let resultBits = Int(bitPattern: result)\n$2for index in 0...argumentCount {\n$2  expo.emplaceUndefined(arguments + index)\n$2}\n$2defer {\n$2  expo.destroyValues(arguments, argumentCount + 1)\n$2}\n$2try JavaScriptActor.assumeIsolated {\n$3try emplacing(JavaScriptValuesBuffer(runtime, start: UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: argumentsBits)!, count: argumentCount), runtime)\n$2}\n$2try throwCppErrorUnlessSucceeded(\n$2  expo.callFunctionInto(runtime.pointee, pointee, arguments, argumentCount, result)\n$2)\n$2try JavaScriptActor.assumeIsolated {\n$4try withResult(JavaScriptUnownedValue(runtime.pointee, UnsafeMutablePointer<facebook.jsi.Value>(bitPattern: resultBits)!), runtime)`
    );
    if (updated === content) {
      console.error('[patch-expo-jsi] ERROR: JavaScriptFunction.swift anchor did not match!');
      process.exit(1);
    }
    fs.writeFileSync(jsFunctionPath, updated, 'utf8');
    console.log('[patch-expo-jsi] Successfully patched JavaScriptFunction.swift');
  } else {
    console.log('[patch-expo-jsi] JavaScriptFunction.swift pattern not present, skipping.');
  }
} else {
  console.log('[patch-expo-jsi] JavaScriptFunction.swift not found, skipping.');
}

// 6. Patch JavaScriptCodable+Containers.swift (fixes sending 'base' risks causing data races)
const jsCodableContainersPath = path.resolve(__dirname, '../node_modules/expo-modules-jsi/apple/Sources/ExpoModulesJSI/Coding/JavaScriptCodable+Containers.swift');
if (fs.existsSync(jsCodableContainersPath)) {
  let content = fs.readFileSync(jsCodableContainersPath, 'utf8');
  if (content.includes('let baseBits = Int(bitPattern: base)')) {
    console.log('[patch-expo-jsi] JavaScriptCodable+Containers.swift already patched.');
  } else if (content.includes('nonisolated(unsafe) let base = buffer.baseAddress')) {
    const updated = content.replace(
      /nonisolated\(unsafe\) let base = buffer\.baseAddress\r?\n(\s*)nonisolated\(unsafe\) var initialized = 0\r?\n(\s*)\/\/ Also when `Element\.decode` throws, so the elements decoded so far are deinitialized\.\r?\n(\s*)defer \{\r?\n\s*initializedCount = initialized\r?\n\s*\}\r?\n\s*try JavaScriptActor\.assumeIsolated \{\r?\n(\s*)try array\.forEachUnowned\(count: count\) \{ element in\r?\n(\s*)\(base\.unsafelyUnwrapped \+ initialized\)\.initialize\(to: try Element\.decode\(element, in: runtime\)\)/,
      `let base = buffer.baseAddress\n$1let baseBits = Int(bitPattern: base)\n$1nonisolated(unsafe) var initialized = 0\n$2// Also when \`Element.decode\` throws, so the elements decoded so far are deinitialized.\n$3defer {\n$3  initializedCount = initialized\n$3}\n$3try JavaScriptActor.assumeIsolated {\n$4let isolatedBase = UnsafeMutablePointer<Element>(bitPattern: baseBits)\n$4try array.forEachUnowned(count: count) { element in\n$5(isolatedBase.unsafelyUnwrapped + initialized).initialize(to: try Element.decode(element, in: runtime))`
    );
    if (updated === content) {
      console.error('[patch-expo-jsi] ERROR: JavaScriptCodable+Containers.swift anchor did not match!');
      process.exit(1);
    }
    fs.writeFileSync(jsCodableContainersPath, updated, 'utf8');
    console.log('[patch-expo-jsi] Successfully patched JavaScriptCodable+Containers.swift');
  } else {
    console.log('[patch-expo-jsi] JavaScriptCodable+Containers.swift pattern not present, skipping.');
  }
} else {
  console.log('[patch-expo-jsi] JavaScriptCodable+Containers.swift not found, skipping.');
}

console.log('[patch-expo-jsi] Finished patching.');
