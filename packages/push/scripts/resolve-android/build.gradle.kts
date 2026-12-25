// Resolves com.google.firebase:firebase-messaging's runtime closure as an Android app's Gradle build would (AARs and
// jars, Kotlin multiplatform libraries' Android/JVM variants), and prints one line per artifact: group:name:version file.
val platformType = Attribute.of("org.jetbrains.kotlin.platform.type", String::class.java)
repositories { google(); mavenCentral() }
dependencies.attributesSchema {
    attribute(platformType) {
        compatibilityRules.add(AndroidAcceptsJvm::class.java)
        disambiguationRules.add(PreferAndroid::class.java)
    }
}
class AndroidAcceptsJvm : AttributeCompatibilityRule<String> {
    override fun execute(d: CompatibilityCheckDetails<String>) { if (d.consumerValue == "androidJvm" && d.producerValue == "jvm") d.compatible() }
}
class PreferAndroid : AttributeDisambiguationRule<String> {
    override fun execute(d: MultipleCandidatesDetails<String>) { if ("androidJvm" in d.candidateValues) d.closestMatch("androidJvm") else if ("jvm" in d.candidateValues) d.closestMatch("jvm") }
}
val fcm by configurations.creating {
    isCanBeConsumed = false
    isCanBeResolved = true
    attributes {
        attribute(Usage.USAGE_ATTRIBUTE, objects.named(Usage.JAVA_RUNTIME))
        attribute(Category.CATEGORY_ATTRIBUTE, objects.named(Category.LIBRARY))
        attribute(platformType, "androidJvm")
    }
}
dependencies { fcm(providers.gradleProperty("coords").getOrElse("com.google.firebase:firebase-messaging:26.0.2")) }
tasks.register("closure") {
    val arts = fcm.incoming.artifacts
    doLast {
        for (a in arts.artifacts) {
            val id = a.id.componentIdentifier
            println("ART ${id.displayName} ${a.file}")
        }
    }
}
