package org.matchday.live

import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Cleartext http is allowed only in the debug build, and only to the local
 * test stack. Reads the manifests and the network security config from the
 * source tree (no Android runtime needed).
 */
class CleartextConfigTest {
    private val src = File(System.getProperty("matchday.appSrc") ?: error("matchday.appSrc not set"))
    private val androidNs = "http://schemas.android.com/apk/res/android"

    private fun xml(path: String): Element {
        val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        return factory.newDocumentBuilder().parse(File(src, path)).documentElement
    }

    private fun Element.child(name: String): Element = getElementsByTagName(name).item(0) as Element

    @Test
    fun `the main manifest forbids cleartext and has no network security config`() {
        val application = xml("main/AndroidManifest.xml").child("application")
        assertEquals("false", application.getAttributeNS(androidNs, "usesCleartextTraffic"))
        assertEquals("", application.getAttributeNS(androidNs, "networkSecurityConfig"))
    }

    @Test
    fun `the debug build allows cleartext only to 10_0_2_2, localhost and 127_0_0_1`() {
        val application = xml("debug/AndroidManifest.xml").child("application")
        assertEquals("@xml/network_security_config", application.getAttributeNS(androidNs, "networkSecurityConfig"))
        val config = xml("debug/res/xml/network_security_config.xml")
        assertEquals("false", config.child("base-config").getAttribute("cleartextTrafficPermitted"))
        val domainConfigs = config.getElementsByTagName("domain-config")
        assertEquals(1, domainConfigs.length)
        val domainConfig = domainConfigs.item(0) as Element
        assertEquals("true", domainConfig.getAttribute("cleartextTrafficPermitted"))
        val domains = domainConfig.getElementsByTagName("domain")
        val names = (0 until domains.length).map { (domains.item(it) as Element) }
        assertEquals(setOf("10.0.2.2", "localhost", "127.0.0.1"), names.map { it.textContent.trim() }.toSet())
        assertTrue(names.all { it.getAttribute("includeSubdomains") == "false" })
    }

    private fun requestedPermissions(path: String): List<String> {
        val nodes = xml(path).getElementsByTagName("uses-permission")
        return (0 until nodes.length).map { (nodes.item(it) as Element).getAttributeNS(androidNs, "name") }
    }

    @Test
    fun `the debug build requests local network access for the test stack, the release build does not`() {
        // Android 17 (API 37) blocks apps from private addresses such as
        // 10.0.2.2 without ACCESS_LOCAL_NETWORK: found on the emulator, phase 3A.
        assertTrue("android.permission.ACCESS_LOCAL_NETWORK" in requestedPermissions("debug/AndroidManifest.xml"))
        assertTrue("android.permission.ACCESS_LOCAL_NETWORK" !in requestedPermissions("main/AndroidManifest.xml"))
    }

    @Test
    fun `there is no network security config outside the debug source set`() {
        val others = src.walkTopDown().filter { it.name == "network_security_config.xml" && !it.path.contains("${File.separator}debug${File.separator}") }
        assertEquals(emptyList(), others.toList())
    }
}
